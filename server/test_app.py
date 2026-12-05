"""Tests for the Klip Info data service. Run: python -m unittest discover -s server -v
Signed Access tokens are produced with a throw-away RSA key generated here (standard library only)."""

import base64
import hashlib
import json
import os
import random
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import app  # noqa: E402

TEAM = "https://test.cloudflareaccess.com"
AUD = "aud-test-123"
ORIGIN = "https://tb.example.com"
EDITOR = "editor@example.com"


# --- throw-away RSA key + JWT signing ------------------------------------------------------------------------
def _is_prime(n, rounds=24):
    if n < 2:
        return False
    for p in (2, 3, 5, 7, 11, 13, 17, 19, 23, 29):
        if n % p == 0:
            return n == p
    d, r = n - 1, 0
    while d % 2 == 0:
        d //= 2
        r += 1
    rng = random.Random(n)
    for _ in range(rounds):
        x = pow(rng.randrange(2, n - 2), d, n)
        if x in (1, n - 1):
            continue
        for _ in range(r - 1):
            x = pow(x, 2, n)
            if x == n - 1:
                break
        else:
            return False
    return True


def _prime(bits, rng):
    while True:
        c = rng.getrandbits(bits) | (1 << (bits - 1)) | 1
        if _is_prime(c):
            return c


def make_key(seed):
    rng, e = random.Random(seed), 65537
    while True:
        p, q = _prime(512, rng), _prime(512, rng)
        phi = (p - 1) * (q - 1)
        if p != q and phi % e:
            return p * q, e, pow(e, -1, phi)


def b64(data):
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def sign(key, kid, claims, alg="RS256"):
    n, _, d = key
    h = b64(json.dumps({"alg": alg, "kid": kid}).encode())
    p = b64(json.dumps(claims).encode())
    k = (n.bit_length() + 7) // 8
    t = app.SHA256_PREFIX + hashlib.sha256(f"{h}.{p}".encode()).digest()
    em = b"\x00\x01" + b"\xff" * (k - len(t) - 3) + b"\x00" + t
    s = pow(int.from_bytes(em, "big"), d, n).to_bytes(k, "big")
    return f"{h}.{p}.{b64(s)}"


KEY = make_key(1)
OTHER_KEY = make_key(2)


def jwk(key, kid):
    n, e, _ = key
    return {"kid": kid, "kty": "RSA", "alg": "RS256",
            "n": b64(n.to_bytes((n.bit_length() + 7) // 8, "big")), "e": b64(e.to_bytes(3, "big"))}


def claims(email=EDITOR, **over):
    c = {"aud": [AUD], "iss": TEAM, "email": email, "exp": int(time.time()) + 600, "iat": int(time.time()),
         "nbf": int(time.time()) - 5, "type": "app"}
    c.update(over)
    return c


def sample_export():
    return {
        "etiketler": [{"genre": f"Tür {i} ", "tags": f"a, b{i},", "main-tags": "ana", "merge-tags": "x",
                       "playlistURL": "Pop http://x\nRap http://y" if i % 2 else ""} for i in range(12)],
        "labels": [{"descriptionTitle": f"Label {i} ", "labelTitle": f"Label {i}"} for i in range(12)],
        "tags": [{"genre": g} for g in ("Pop", "Rap", "Rock", "Arabesk", "Halk", "Caz")],
        "yapimcilar": [{"believe-name": f"Yapımcı {i}"} for i in range(11)],
    }


class RsaTests(unittest.TestCase):
    def test_verify(self):
        tok = sign(KEY, "k1", {"a": 1})
        h, p, s = tok.split(".")
        n, e, _ = KEY
        self.assertTrue(app.rsa_pkcs1_sha256_verify(n, e, f"{h}.{p}".encode(), app.b64url(s)))
        self.assertFalse(app.rsa_pkcs1_sha256_verify(n, e, f"{h}.{p}x".encode(), app.b64url(s)))
        bad = bytearray(app.b64url(s))
        bad[-1] ^= 1
        self.assertFalse(app.rsa_pkcs1_sha256_verify(n, e, f"{h}.{p}".encode(), bytes(bad)))
        self.assertFalse(app.rsa_pkcs1_sha256_verify(n, e, f"{h}.{p}".encode(), b"\x00" * 10))


class VerifierTests(unittest.TestCase):
    def setUp(self):
        self.fetches = 0

        def fetch():
            self.fetches += 1
            return {"keys": [jwk(KEY, "k1")]}
        self.v = app.AccessVerifier(TEAM, AUD, fetch=fetch)

    def check_rejected(self, token):
        with self.assertRaises(app.ApiError) as cm:
            self.v.verify(token)
        self.assertEqual(cm.exception.code, 401)

    def test_valid(self):
        self.assertEqual(self.v.verify(sign(KEY, "k1", claims()))["email"], EDITOR)
        self.v.verify(sign(KEY, "k1", claims(aud=AUD)))  # aud may also be a string

    def test_rejects(self):
        self.check_rejected(sign(KEY, "k1", claims(aud=["baska"])))
        self.check_rejected(sign(KEY, "k1", claims(iss="https://evil.cloudflareaccess.com")))
        self.check_rejected(sign(KEY, "k1", claims(exp=int(time.time()) - 120)))
        self.check_rejected(sign(KEY, "k1", claims(nbf=int(time.time()) + 3600)))
        self.check_rejected(sign(OTHER_KEY, "k1", claims()))            # wrong key, right kid
        self.check_rejected(sign(KEY, "k1", claims(), alg="none"))
        self.check_rejected("abc.def")
        self.check_rejected("e30.e30.")
        tok = sign(KEY, "k1", claims())
        h, p, s = tok.split(".")
        forged = b64(json.dumps(claims(email="attacker@example.com")).encode())
        self.check_rejected(f"{h}.{forged}.{s}")                        # payload swapped, old signature

    def test_unknown_kid_refetch_is_rate_limited(self):
        self.v.verify(sign(KEY, "k1", claims()))
        n = self.fetches
        for _ in range(5):
            self.check_rejected(sign(KEY, "yok", claims()))
        self.assertEqual(self.fetches, n)  # within 30 s: no refetch storm


class ApiTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        app.DB = os.path.join(cls.tmp.name, "klip.db")
        app.VERIFIER = app.AccessVerifier(TEAM, AUD, fetch=lambda: {"keys": [jwk(KEY, "k1")]})
        app.EDITORS = {EDITOR}
        app.ALLOWED_ORIGIN = ORIGIN
        src = os.path.join(cls.tmp.name, "export.json")
        with open(src, "w", encoding="utf-8") as f:
            json.dump(sample_export(), f, ensure_ascii=False)
        cls.src = src
        app.import_data(src)
        cls.srv = ThreadingHTTPServer(("127.0.0.1", 0), app.Handler)
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()
        cls.base = f"http://127.0.0.1:{cls.srv.server_address[1]}/klip/api/"

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()
        cls.srv.server_close()
        cls.tmp.cleanup()

    def req(self, method, path, body=None, email=EDITOR, origin=ORIGIN, xklip=True, token=None):
        headers = {}
        if token is not None:
            headers["Cf-Access-Jwt-Assertion"] = token
        elif email:
            headers["Cf-Access-Jwt-Assertion"] = sign(KEY, "k1", claims(email=email))
        if origin:
            headers["Origin"] = origin
        if xklip:
            headers["X-Klip"] = "1"
        data = None
        if body is not None:
            data = json.dumps(body).encode()
            headers["Content-Type"] = "application/json"
        r = urllib.request.Request(self.base + path, method=method, data=data, headers=headers)
        try:
            with urllib.request.urlopen(r) as resp:
                raw = resp.read()
                return resp.status, json.loads(raw) if raw else None
        except urllib.error.HTTPError as e:
            raw = e.read()
            e.close()
            try:
                return e.code, json.loads(raw) if raw else None
            except ValueError:  # e.g. the server's built-in 501 page
                return e.code, None

    def rows(self, table):
        return self.req("GET", f"tablo/{table}")[1]["satirlar"]

    def test_01_data_matches_import(self):
        code, data = self.req("GET", "data", email=None)
        self.assertEqual(code, 200)
        self.assertEqual(data, sample_export())

    def test_02_identity(self):
        self.assertEqual(self.req("GET", "ben")[1], {"email": EDITOR, "duzenleyebilir": True})
        self.assertEqual(self.req("GET", "ben", email="viewer@example.com")[1]["duzenleyebilir"], False)
        self.assertEqual(self.req("GET", "ben", email=None)[1], {"email": None, "duzenleyebilir": False})
        self.assertEqual(self.req("GET", "ben", token="bozuk")[0], 401)
        self.assertEqual(self.req("GET", "tablo/labels", email=None)[0], 401)
        self.assertEqual(self.req("GET", "tablo/yok")[0], 404)
        self.assertEqual(len(self.req("GET", "sema")[1]["tablolar"]), 4)

    def test_03_write_guards(self):
        body = {"degerler": {"believe-name": "Yeni"}}
        self.assertEqual(self.req("POST", "tablo/yapimcilar", body, email="viewer@example.com")[0], 403)
        self.assertEqual(self.req("POST", "tablo/yapimcilar", body, email=None)[0], 401)
        self.assertEqual(self.req("POST", "tablo/yapimcilar", body, origin="https://evil.example")[0], 403)
        self.assertEqual(self.req("POST", "tablo/yapimcilar", body, origin=None)[0], 403)
        self.assertEqual(self.req("POST", "tablo/yapimcilar", body, xklip=False)[0], 403)
        self.assertEqual(self.req("POST", "tablo/yapimcilar", body,
                                  token=sign(OTHER_KEY, "k1", claims()))[0], 401)
        self.assertEqual(len(self.rows("yapimcilar")), 11)

    def test_04_validation(self):
        bad = [({"believe-name": ""}, 400), ({"believe-name": "x", "fazla": "y"}, 400),
               ({"believe-name": "x" * 301}, 400), ({"believe-name": "a\x07b"}, 400), ({"believe-name": 5}, 400)]
        for values, code in bad:
            self.assertEqual(self.req("POST", "tablo/yapimcilar", {"degerler": values})[0], code, values)
        self.assertEqual(self.req("POST", "tablo/yapimcilar", {"yanlis": 1})[0], 400)
        self.assertEqual(len(self.rows("yapimcilar")), 11)

    def test_05_crud_history_undo(self):
        code, row = self.req("POST", "tablo/yapimcilar", {"degerler": {"believe-name": "  Yeni Yapımcı \r\n"}})
        self.assertEqual(code, 201)
        self.assertEqual(row["degerler"], {"believe-name": "Yeni Yapımcı"})  # trimmed, single line
        rid = row["id"]
        self.assertEqual(self.req("GET", "data")[1]["yapimcilar"][-1], {"believe-name": "Yeni Yapımcı"})

        code, row2 = self.req("PUT", f"tablo/yapimcilar/{rid}",
                              {"degerler": {"believe-name": "Yeni Ad"}, "onceki": row["degerler"]})
        self.assertEqual((code, row2["degerler"]["believe-name"]), (200, "Yeni Ad"))
        # stale "onceki" -> conflict, nothing changes
        code, _ = self.req("PUT", f"tablo/yapimcilar/{rid}",
                           {"degerler": {"believe-name": "Üstüne yazma"}, "onceki": row["degerler"]})
        self.assertEqual(code, 409)

        hist = self.req("GET", "gecmis?tablo=yapimcilar")[1]["kayitlar"]
        self.assertEqual([h["islem"] for h in hist[:2]], ["degistir", "ekle"])
        self.assertEqual(hist[0]["kim"], EDITOR)
        self.assertEqual(self.req("GET", "gecmis", email="viewer@example.com")[0], 403)

        # undo the rename -> old name back; undoing twice is refused
        self.assertEqual(self.req("POST", f"gecmis/{hist[0]['id']}/geri-al")[0], 200)
        self.assertEqual(self.req("POST", f"gecmis/{hist[0]['id']}/geri-al")[0], 409)
        self.assertEqual(self.req("GET", "data")[1]["yapimcilar"][-1], {"believe-name": "Yeni Yapımcı"})

        # delete, then undo the delete -> same id and position
        before = self.rows("yapimcilar")
        self.assertEqual(self.req("DELETE", f"tablo/yapimcilar/{rid}")[0], 200)
        self.assertEqual(self.req("DELETE", f"tablo/yapimcilar/{rid}")[0], 404)
        del_id = self.req("GET", "gecmis")[1]["kayitlar"][0]["id"]
        # a new row must not take the deleted id
        code, other = self.req("POST", "tablo/yapimcilar", {"degerler": {"believe-name": "Başka"}})
        self.assertNotEqual(other["id"], rid)
        self.assertEqual(self.req("POST", f"gecmis/{del_id}/geri-al")[0], 200)
        after = [r for r in self.rows("yapimcilar") if r["id"] != other["id"]]
        self.assertEqual(after, before)
        # undo the creation of "Başka"
        add_id = next(h["id"] for h in self.req("GET", "gecmis")[1]["kayitlar"]
                      if h["islem"] == "ekle" and h["kayit_id"] == other["id"])
        self.assertEqual(self.req("POST", f"gecmis/{add_id}/geri-al")[0], 200)
        self.assertEqual(self.rows("yapimcilar"), before)

    def test_06_multiline_and_order(self):
        rows = self.rows("etiketler")
        r = rows[1]
        vals = dict(r["degerler"], playlistURL="A http://a\r\nB http://b")
        code, row = self.req("PUT", f"tablo/etiketler/{r['id']}", {"degerler": vals, "onceki": r["degerler"]})
        self.assertEqual(code, 200)
        self.assertEqual(row["degerler"]["playlistURL"], "A http://a\nB http://b")
        data = self.req("GET", "data")[1]
        self.assertEqual(list(data["etiketler"][1]), ["genre", "tags", "main-tags", "merge-tags", "playlistURL"])
        self.assertEqual(data["etiketler"][1]["genre"], "Tür 1")  # trimmed on save
        self.assertEqual(data["etiketler"][2]["genre"], "Tür 2 ")  # untouched rows keep their spacing

    def test_07_etag(self):
        r = urllib.request.urlopen(self.base + "data")
        etag = r.headers["ETag"]
        r.close()
        with self.assertRaises(urllib.error.HTTPError) as cm:
            urllib.request.urlopen(urllib.request.Request(self.base + "data", headers={"If-None-Match": etag}))
        self.assertEqual(cm.exception.code, 304)
        cm.exception.close()

    def test_08_import_refuses_after_edits(self):
        with self.assertRaises(ValueError):
            app.import_data(self.src)
        app.import_data(self.src, force=True)
        self.assertEqual(self.req("GET", "data")[1], sample_export())
        app.import_data(self.src)  # no edits since the last import -> allowed again

    def test_09_unknown_routes(self):
        self.assertEqual(self.req("GET", "../../etc/passwd")[0], 404)
        self.assertEqual(self.req("PATCH", "tablo/labels/1", {})[0], 501)
        self.assertEqual(self.req("POST", "data", {})[0], 405)


if __name__ == "__main__":
    unittest.main()
