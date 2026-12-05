#!/usr/bin/env python3
"""Klip Info veri servisi (tb.sezerc.com/klip/api/).

Python standard library only (sqlite3 + http.server). Runs in its own locked-down container on the server.

  python3 app.py sun                               serve the API (KLIP_LISTEN, default 0.0.0.0:8080)
  python3 app.py ice-aktar <url|dosya> [--zorla]   replace all data with a JSON export in the Worker's format

Endpoints (all under /klip/api/):
  GET  data                          all data in the app's format (same as the old Worker), ETag
  GET  saglik                        health: row counts, last import
  GET  ben                           who am I, may I edit
  GET  sema                          tables and fields (for the editor UI)
  GET  tablo/<tablo>                 rows with ids
  POST tablo/<tablo>                 add a row            {"degerler": {...}}
  PUT  tablo/<tablo>/<id>            change a row         {"degerler": {...}, "onceki": {...}}
  DEL  tablo/<tablo>/<id>            delete a row         ({"onceki": {...}} optional)
  GET  gecmis[?tablo=&limit=]        change history (editors only)
  POST gecmis/<id>/geri-al           undo one change (editors only)

Identity: Cloudflare Access puts a signed JWT (Cf-Access-Jwt-Assertion) on every request that passed the login.
It is verified here (RS256 against the team's public keys, audience = the tb Access app); the e-mail inside it
must be listed in KLIP_EDITORS to change anything. Writes also need Origin == KLIP_ALLOWED_ORIGIN and X-Klip: 1.

Configuration (environment):
  KLIP_DB               SQLite file (default /data/klip.db)
  KLIP_ACCESS_TEAM      e.g. https://<team>.cloudflareaccess.com
  KLIP_ACCESS_AUD       audience tag of the Access application
  KLIP_EDITORS          comma separated e-mail addresses allowed to edit
  KLIP_ALLOWED_ORIGIN   page origin allowed to send writes (e.g. https://tb.sezerc.com)
  KLIP_DEV_EMAIL        LOCAL DEVELOPMENT ONLY: act as this user without Access (refused when KLIP_ACCESS_AUD is set)
  KLIP_LISTEN           host:port (default 0.0.0.0:8080)
"""

import base64
import datetime
import hashlib
import hmac
import json
import os
import re
import sqlite3
import sys
import threading
import time
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

DB = os.environ.get("KLIP_DB", "/data/klip.db")
ACCESS_TEAM = os.environ.get("KLIP_ACCESS_TEAM", "").rstrip("/")
ACCESS_AUD = os.environ.get("KLIP_ACCESS_AUD", "").strip()
EDITORS = {e.strip().lower() for e in os.environ.get("KLIP_EDITORS", "").split(",") if e.strip()}
ALLOWED_ORIGIN = os.environ.get("KLIP_ALLOWED_ORIGIN", "").strip()
DEV_EMAIL = os.environ.get("KLIP_DEV_EMAIL", "").strip().lower()
_host, _, _port = os.environ.get("KLIP_LISTEN", "0.0.0.0:8080").rpartition(":")
LISTEN = (_host or "0.0.0.0", int(_port))
PREFIX = "/klip/api/"
SCHEMA_VERSION = "2"
MAX_BODY = 256 * 1024

# Tables. "alanlar" are in the JSON key order of /data (the app relies on that format):
# (json key, column, label, max length, multi-line, required)
TABLES = {
    "etiketler": {
        "tablo": "etiketler", "baslik": "Etiketler",
        "aciklama": "Türe göre klip etiketleri ve playlist bağlantıları",
        "alanlar": [("genre", "genre", "Tür", 200, False, True),
                    ("tags", "tags", "Tür etiketleri", 2000, True, False),
                    ("main-tags", "main_tags", "Ana etiketler", 4000, True, False),
                    ("merge-tags", "merge_tags", "Birleşik etiketler", 4000, True, False),
                    ("playlistURL", "playlist_url", "Playlist bağlantıları", 2000, True, False)],
    },
    "labels": {
        "tablo": "labels", "baslik": "Label'lar",
        "aciklama": "Label adı ve açıklamada görünen adı",
        "alanlar": [("descriptionTitle", "description_title", "Açıklamada görünen ad", 300, False, False),
                    ("labelTitle", "label_title", "Label adı", 300, False, True)],
    },
    "tags": {
        "tablo": "turler", "baslik": "Türler",
        "aciklama": "Tür seçim listesi",
        "alanlar": [("genre", "genre", "Tür", 200, False, True)],
    },
    "yapimcilar": {
        "tablo": "yapimcilar", "baslik": "Yapımcılar",
        "aciklama": "Believe'deki yapımcı adları",
        "alanlar": [("believe-name", "believe_name", "Believe adı", 300, False, True)],
    },
}
# Refuse imports that look broken (empty or truncated source), so a bad export can never wipe the data.
MIN_ROWS = {"etiketler": 10, "labels": 10, "tags": 5, "yapimcilar": 10}

SCHEMA = """
CREATE TABLE IF NOT EXISTS etiketler (
  id INTEGER PRIMARY KEY, sira INTEGER NOT NULL,
  genre TEXT NOT NULL, tags TEXT NOT NULL, main_tags TEXT NOT NULL, merge_tags TEXT NOT NULL, playlist_url TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS labels (
  id INTEGER PRIMARY KEY, sira INTEGER NOT NULL, description_title TEXT NOT NULL, label_title TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS turler (
  id INTEGER PRIMARY KEY, sira INTEGER NOT NULL, genre TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS yapimcilar (
  id INTEGER PRIMARY KEY, sira INTEGER NOT NULL, believe_name TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS meta (anahtar TEXT PRIMARY KEY, deger TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS degisiklikler (
  id INTEGER PRIMARY KEY, zaman TEXT NOT NULL, kim TEXT NOT NULL, tablo TEXT NOT NULL, kayit_id INTEGER,
  islem TEXT NOT NULL, once TEXT, sonra TEXT, geri_alan INTEGER);
CREATE INDEX IF NOT EXISTS degisiklikler_tablo ON degisiklikler (tablo, id);
"""

WRITE_LOCK = threading.Lock()


class ApiError(Exception):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def now_iso():
    return datetime.datetime.now().astimezone().isoformat(timespec="seconds")


def connect(readonly=False):
    if readonly:
        conn = sqlite3.connect(f"file:{DB}?mode=ro", uri=True, timeout=10)
    else:
        conn = sqlite3.connect(DB, timeout=30, isolation_level=None)
    conn.execute("PRAGMA temp_store=MEMORY")
    return conn


def migrate():
    os.makedirs(os.path.dirname(DB) or ".", exist_ok=True)
    conn = connect()
    try:
        conn.execute("PRAGMA journal_mode=DELETE")
        conn.execute("BEGIN IMMEDIATE")
        for stmt in SCHEMA.split(";"):
            if stmt.strip():
                conn.execute(stmt)
        conn.execute("INSERT OR REPLACE INTO meta (anahtar, deger) VALUES ('sema_surumu', ?)", (SCHEMA_VERSION,))
        conn.execute("COMMIT")
    finally:
        conn.close()


def cols(key):
    return [c for _, c, *_ in TABLES[key]["alanlar"]]


def jkeys(key):
    return [k for k, *_ in TABLES[key]["alanlar"]]


def build(conn):
    out = {}
    for key, t in TABLES.items():
        rows = conn.execute(f"SELECT {', '.join(cols(key))} FROM {t['tablo']} ORDER BY sira, id").fetchall()
        out[key] = [dict(zip(jkeys(key), r)) for r in rows]
    return out


def encode(data):
    return json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode()


# --- Cloudflare Access JWT (RS256) -------------------------------------------------------------------------
def b64url(s):
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


# DER prefix of DigestInfo for SHA-256 (RFC 8017, 9.2 note 1)
SHA256_PREFIX = bytes.fromhex("3031300d060960864801650304020105000420")


def rsa_pkcs1_sha256_verify(n, e, message, signature):
    """RSASSA-PKCS1-v1_5 verification: rebuild the full expected encoding and compare it as a whole."""
    k = (n.bit_length() + 7) // 8
    if len(signature) != k or k < len(SHA256_PREFIX) + 32 + 11:
        return False
    s = int.from_bytes(signature, "big")
    if s >= n:
        return False
    em = pow(s, e, n).to_bytes(k, "big")
    t = SHA256_PREFIX + hashlib.sha256(message).digest()
    expected = b"\x00\x01" + b"\xff" * (k - len(t) - 3) + b"\x00" + t
    return hmac.compare_digest(em, expected)


class AccessVerifier:
    def __init__(self, team, aud, fetch=None):
        self.team, self.aud = team, aud
        self.keys, self.fetched = {}, 0.0
        self.lock = threading.Lock()
        self.fetch = fetch or self._fetch

    def _fetch(self):
        req = urllib.request.Request(self.team + "/cdn-cgi/access/certs", headers={"User-Agent": "klip-api"})
        with urllib.request.urlopen(req, timeout=10) as r:
            return json.loads(r.read())

    def key(self, kid):
        with self.lock:
            stale = time.time() - self.fetched > 3600
            if (kid not in self.keys or stale) and time.time() - self.fetched > 30:
                data = self.fetch()
                self.keys = {k["kid"]: (int.from_bytes(b64url(k["n"]), "big"), int.from_bytes(b64url(k["e"]), "big"))
                             for k in data.get("keys", []) if k.get("kty") == "RSA" and "kid" in k}
                self.fetched = time.time()
            return self.keys.get(kid)

    def verify(self, token):
        """Returns the verified claims, or raises ApiError(401)."""
        try:
            h64, p64, s64 = token.split(".")
            header, claims = json.loads(b64url(h64)), json.loads(b64url(p64))
            sig = b64url(s64)
        except (ValueError, TypeError):
            raise ApiError(401, "Geçersiz oturum belgesi")
        if header.get("alg") != "RS256":
            raise ApiError(401, "Desteklenmeyen imza")
        try:
            key = self.key(str(header.get("kid")))
        except OSError:
            raise ApiError(503, "Oturum anahtarları alınamadı")
        if not key or not rsa_pkcs1_sha256_verify(key[0], key[1], f"{h64}.{p64}".encode(), sig):
            raise ApiError(401, "Oturum imzası doğrulanamadı")
        aud = claims.get("aud")
        auds = aud if isinstance(aud, list) else [aud]
        now = time.time()
        if self.aud not in auds or claims.get("iss") != self.team:
            raise ApiError(401, "Oturum bu uygulamaya ait değil")
        if not isinstance(claims.get("exp"), (int, float)) or claims["exp"] < now - 30:
            raise ApiError(401, "Oturum süresi dolmuş; sayfayı yenileyin")
        if isinstance(claims.get("nbf"), (int, float)) and claims["nbf"] > now + 60:
            raise ApiError(401, "Oturum henüz geçerli değil")
        return claims


VERIFIER = AccessVerifier(ACCESS_TEAM, ACCESS_AUD) if ACCESS_TEAM and ACCESS_AUD else None


def identity(headers):
    """E-mail of the signed-in user (lower case) or None."""
    if VERIFIER is None:
        return DEV_EMAIL or None
    token = headers.get("Cf-Access-Jwt-Assertion")
    if not token:
        return None
    email = VERIFIER.verify(token).get("email")
    return email.lower() if isinstance(email, str) and email else None


# --- validation ----------------------------------------------------------------------------------------------
CONTROL = re.compile(r"[\x00-\x08\x0b-\x1f\x7f]")


def clean_values(key, values, partial_ok=False):
    if not isinstance(values, dict):
        raise ApiError(400, "degerler bir nesne olmalı")
    fields = TABLES[key]["alanlar"]
    unknown = set(values) - {f[0] for f in fields}
    if unknown:
        raise ApiError(400, f"Bilinmeyen alan: {', '.join(sorted(unknown))}")
    out = {}
    for jkey, _, label, maxlen, multiline, required in fields:
        v = values.get(jkey, "")
        if v is None:
            v = ""
        if not isinstance(v, str):
            raise ApiError(400, f"{label}: metin olmalı")
        v = v.replace("\r\n", "\n").replace("\r", "\n").strip()
        if not multiline:
            v = v.replace("\n", " ")
        if CONTROL.search(v):
            raise ApiError(400, f"{label}: geçersiz karakter içeriyor")
        if len(v) > maxlen:
            raise ApiError(400, f"{label}: en fazla {maxlen} karakter")
        if required and not v:
            raise ApiError(400, f"{label} boş olamaz")
        out[jkey] = v
    return out


def table_key(name):
    if name not in TABLES:
        raise ApiError(404, "Bilinmeyen tablo")
    return name


# --- data access ---------------------------------------------------------------------------------------------
def row_dict(key, r):
    return {"id": r[0], "sira": r[1], "degerler": dict(zip(jkeys(key), r[2:]))}


def fetch_row(conn, key, rid):
    r = conn.execute(f"SELECT id, sira, {', '.join(cols(key))} FROM {TABLES[key]['tablo']} WHERE id = ?",
                     (rid,)).fetchone()
    return row_dict(key, r) if r else None


def list_rows(key):
    conn = connect(readonly=True)
    try:
        rs = conn.execute(f"SELECT id, sira, {', '.join(cols(key))} FROM {TABLES[key]['tablo']} ORDER BY sira, id").fetchall()
    finally:
        conn.close()
    return {"tablo": key, "satirlar": [row_dict(key, r) for r in rs]}


def log_change(conn, who, key, rid, action, before, after):
    cur = conn.execute("INSERT INTO degisiklikler (zaman, kim, tablo, kayit_id, islem, once, sonra) VALUES (?,?,?,?,?,?,?)",
                       (now_iso(), who, key, rid, action,
                        json.dumps(before, ensure_ascii=False) if before is not None else None,
                        json.dumps(after, ensure_ascii=False) if after is not None else None))
    return cur.lastrowid


def write(fn):
    """Run fn(conn) in one IMMEDIATE transaction, serialised in this process."""
    with WRITE_LOCK:
        conn = connect()
        try:
            conn.execute("BEGIN IMMEDIATE")
            result = fn(conn)
            conn.execute("COMMIT")
            return result
        except BaseException:
            if conn.in_transaction:
                conn.execute("ROLLBACK")
            raise
        finally:
            conn.close()


def insert_row(conn, key, values, sira=None, rid=None):
    t = TABLES[key]["tablo"]
    if sira is None:
        sira = conn.execute(f"SELECT COALESCE(MAX(sira), -1) + 1 FROM {t}").fetchone()[0]
    if rid is None:  # never reuse an id that the history already refers to
        rid = conn.execute(f"SELECT MAX(COALESCE((SELECT MAX(id) FROM {t}), 0), "
                           "COALESCE((SELECT MAX(kayit_id) FROM degisiklikler WHERE tablo = ?), 0)) + 1",
                           (key,)).fetchone()[0]
    c = cols(key)
    cur = conn.execute(f"INSERT INTO {t} (id, sira, {', '.join(c)}) VALUES (?, ?{', ?' * len(c)})",
                       (rid, sira, *(values[k] for k in jkeys(key))))
    return cur.lastrowid


def create(key, values, who):
    values = clean_values(key, values)

    def fn(conn):
        rid = insert_row(conn, key, values)
        row = fetch_row(conn, key, rid)
        log_change(conn, who, key, rid, "ekle", None, row)
        return row
    return write(fn)


def update(key, rid, values, previous, who):
    values = clean_values(key, values)

    def fn(conn):
        old = fetch_row(conn, key, rid)
        if not old:
            raise ApiError(404, "Kayıt bulunamadı (silinmiş olabilir)")
        if previous is not None and previous != old["degerler"]:
            raise ApiError(409, "Bu kayıt siz düzenlerken değişmiş; listeyi yenileyip tekrar deneyin")
        if values == old["degerler"]:
            return old
        conn.execute(f"UPDATE {TABLES[key]['tablo']} SET {', '.join(f'{c} = ?' for c in cols(key))} WHERE id = ?",
                     (*(values[k] for k in jkeys(key)), rid))
        new = fetch_row(conn, key, rid)
        log_change(conn, who, key, rid, "degistir", old, new)
        return new
    return write(fn)


def delete(key, rid, previous, who):
    def fn(conn):
        old = fetch_row(conn, key, rid)
        if not old:
            raise ApiError(404, "Kayıt bulunamadı (zaten silinmiş olabilir)")
        if previous is not None and previous != old["degerler"]:
            raise ApiError(409, "Bu kayıt siz bakarken değişmiş; listeyi yenileyip tekrar deneyin")
        conn.execute(f"DELETE FROM {TABLES[key]['tablo']} WHERE id = ?", (rid,))
        log_change(conn, who, key, rid, "sil", old, None)
        return {"ok": True}
    return write(fn)


def history(key=None, limit=100):
    limit = max(1, min(int(limit), 500))
    conn = connect(readonly=True)
    try:
        q = "SELECT id, zaman, kim, tablo, kayit_id, islem, once, sonra, geri_alan FROM degisiklikler"
        args = []
        if key:
            q += " WHERE tablo = ?"
            args.append(key)
        rs = conn.execute(q + " ORDER BY id DESC LIMIT ?", (*args, limit)).fetchall()
    finally:
        conn.close()
    return {"kayitlar": [{"id": r[0], "zaman": r[1], "kim": r[2], "tablo": r[3], "kayit_id": r[4], "islem": r[5],
                          "once": json.loads(r[6]) if r[6] else None, "sonra": json.loads(r[7]) if r[7] else None,
                          "geri_alan": r[8]} for r in rs]}


def undo(change_id, who):
    def fn(conn):
        r = conn.execute("SELECT tablo, kayit_id, islem, once, sonra, geri_alan FROM degisiklikler WHERE id = ?",
                         (change_id,)).fetchone()
        if not r:
            raise ApiError(404, "Değişiklik bulunamadı")
        key, rid, action, before, after, undone = r
        if undone:
            raise ApiError(409, "Bu değişiklik zaten geri alınmış")
        if key not in TABLES or action not in ("ekle", "degistir", "sil"):
            raise ApiError(400, "Bu değişiklik geri alınamaz")
        before = json.loads(before) if before else None
        after = json.loads(after) if after else None
        current = fetch_row(conn, key, rid)
        if action == "ekle":
            if not current or current["degerler"] != after["degerler"]:
                raise ApiError(409, "Kayıt sonradan değişmiş; geri alınamaz")
            conn.execute(f"DELETE FROM {TABLES[key]['tablo']} WHERE id = ?", (rid,))
            new_id = log_change(conn, who, key, rid, "sil", current, None)
        elif action == "degistir":
            if not current or current["degerler"] != after["degerler"]:
                raise ApiError(409, "Kayıt sonradan değişmiş; geri alınamaz")
            conn.execute(f"UPDATE {TABLES[key]['tablo']} SET {', '.join(f'{c} = ?' for c in cols(key))} WHERE id = ?",
                         (*(before["degerler"][k] for k in jkeys(key)), rid))
            new_id = log_change(conn, who, key, rid, "degistir", current, fetch_row(conn, key, rid))
        else:  # sil -> put it back with the same id and position
            if current:
                raise ApiError(409, "Bu kimlikte bir kayıt zaten var")
            insert_row(conn, key, before["degerler"], sira=before["sira"], rid=rid)
            new_id = log_change(conn, who, key, rid, "ekle", None, fetch_row(conn, key, rid))
        conn.execute("UPDATE degisiklikler SET geri_alan = ? WHERE id = ?", (new_id, change_id))
        return {"ok": True, "degisiklik": new_id}
    return write(fn)


# --- import --------------------------------------------------------------------------------------------------
def validate_export(data):
    if not isinstance(data, dict) or set(data) != set(TABLES):
        got = sorted(data) if isinstance(data, dict) else type(data).__name__
        raise ValueError(f"beklenen anahtarlar {sorted(TABLES)}, gelen {got}")
    for key in TABLES:
        rows = data[key]
        if not isinstance(rows, list) or len(rows) < MIN_ROWS[key]:
            raise ValueError(f"{key}: en az {MIN_ROWS[key]} satır bekleniyordu ({len(rows) if isinstance(rows, list) else '-'})")
        want = jkeys(key)
        for i, r in enumerate(rows):
            if not isinstance(r, dict) or list(r) != want or not all(isinstance(v, str) for v in r.values()):
                raise ValueError(f"{key}[{i}]: beklenmeyen satır biçimi ({json.dumps(r, ensure_ascii=False)[:120]})")


def load_source(src):
    if src.startswith("https://"):
        req = urllib.request.Request(src, headers={"Accept": "application/json", "User-Agent": "klip-api-import"})
        with urllib.request.urlopen(req, timeout=30) as r:
            return json.loads(r.read())
    with open(src, encoding="utf-8") as f:
        return json.load(f)


def import_data(src, force=False):
    """Replace all rows 1:1 (order, spacing and duplicates kept). Refuses if edits exist, unless forced."""
    data = load_source(src)
    validate_export(data)
    migrate()

    def fn(conn):
        edits = conn.execute("SELECT COUNT(*) FROM degisiklikler WHERE islem IN ('ekle','degistir','sil') AND id > "
                             "(SELECT COALESCE(MAX(id), 0) FROM degisiklikler WHERE islem = 'ice-aktar')").fetchone()[0]
        if edits and not force:
            raise ValueError(f"veritabanında arayüzden yapılmış {edits} değişiklik var; içe aktarma bunların üzerine "
                             "yazar. Yine de yapmak için --zorla ekleyin")
        for key, t in TABLES.items():
            conn.execute(f"DELETE FROM {t['tablo']}")
            c = cols(key)
            conn.executemany(f"INSERT INTO {t['tablo']} (sira, {', '.join(c)}) VALUES (?{', ?' * len(c)})",
                             [(i, *(r[k] for k in jkeys(key))) for i, r in enumerate(data[key])])
        if build(conn) != data:  # the database must reproduce the source exactly
            raise ValueError("doğrulama başarısız: veritabanından üretilen JSON kaynakla aynı değil")
        meta = {"son_ice_aktarma": now_iso(), "kaynak": src if src.startswith("https://") else os.path.basename(src),
                "kaynak_sha256": hashlib.sha256(encode(data)).hexdigest()}
        conn.executemany("INSERT OR REPLACE INTO meta (anahtar, deger) VALUES (?, ?)", meta.items())
        log_change(conn, "ice-aktarma", "*", None, "ice-aktar", None,
                   {k: len(v) for k, v in data.items()} | {"kaynak": meta["kaynak"]})
        return meta
    meta = write(fn)
    print("içe aktarıldı:", ", ".join(f"{k} {len(v)}" for k, v in data.items()), f"({meta['son_ice_aktarma']})")


# --- HTTP ----------------------------------------------------------------------------------------------------
_cache = {"key": None, "body": b"", "etag": ""}
_cache_lock = threading.Lock()


def current_data():
    """JSON body + ETag, rebuilt only when the database file changes."""
    st = os.stat(DB)
    key = (st.st_mtime_ns, st.st_size)
    with _cache_lock:
        if _cache["key"] != key:
            conn = connect(readonly=True)
            try:
                body = encode(build(conn))
            finally:
                conn.close()
            _cache.update(key=key, body=body, etag='"' + hashlib.sha256(body).hexdigest()[:32] + '"')
        return _cache["body"], _cache["etag"]


def health():
    conn = connect(readonly=True)
    try:
        counts = {k: conn.execute(f"SELECT COUNT(*) FROM {t['tablo']}").fetchone()[0] for k, t in TABLES.items()}
        meta = dict(conn.execute("SELECT anahtar, deger FROM meta").fetchall())
        last = conn.execute("SELECT zaman FROM degisiklikler ORDER BY id DESC LIMIT 1").fetchone()
    finally:
        conn.close()
    return {"ok": True, "satirlar": counts, "son_ice_aktarma": meta.get("son_ice_aktarma"),
            "son_degisiklik": last[0] if last else None, "sema_surumu": meta.get("sema_surumu")}


def schema_info():
    return {"tablolar": [{"ad": k, "baslik": t["baslik"], "aciklama": t["aciklama"],
                          "alanlar": [{"ad": f[0], "etiket": f[2], "uzunluk": f[3], "cok_satir": f[4], "zorunlu": f[5]}
                                      for f in t["alanlar"]]}
                         for k, t in TABLES.items()]}


class Handler(BaseHTTPRequestHandler):
    server_version = "klip-api"
    sys_version = ""
    user = None

    def _send(self, code, payload, extra=None):
        body = payload if isinstance(payload, bytes) else encode(payload)
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-cache")
        self.send_header("X-Content-Type-Options", "nosniff")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _route(self):
        url = urllib.parse.urlsplit(self.path)
        if not url.path.startswith(PREFIX):
            raise ApiError(404, "Bulunamadı")
        return url.path[len(PREFIX):].strip("/").split("/"), urllib.parse.parse_qs(url.query)

    def _user(self):
        if self.user is None:
            self.user = identity(self.headers) or ""
        return self.user

    def _editor(self):
        who = self._user()
        if not who:
            raise ApiError(401, "Oturum bulunamadı; sayfayı yenileyin")
        if who not in EDITORS and not (VERIFIER is None and DEV_EMAIL):
            raise ApiError(403, "Veriyi düzenleme yetkiniz yok")
        return who

    def _check_write(self):
        if ALLOWED_ORIGIN and self.headers.get("Origin") != ALLOWED_ORIGIN:
            raise ApiError(403, "İzin yok (kaynak)")
        if self.headers.get("X-Klip") != "1":
            raise ApiError(403, "İzin yok")
        return self._editor()

    def _body(self):
        try:
            n = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            raise ApiError(400, "Geçersiz istek")
        if n > MAX_BODY:
            raise ApiError(413, "İstek çok büyük")
        if n == 0:
            return {}
        try:
            data = json.loads(self.rfile.read(n))
        except (ValueError, UnicodeDecodeError):
            raise ApiError(400, "Geçersiz JSON")
        if not isinstance(data, dict):
            raise ApiError(400, "Geçersiz istek")
        return data

    def _handle(self, method):
        try:
            parts, query = self._route()
            code, payload, extra = self._dispatch(method, parts, query)
        except ApiError as exc:
            code, payload, extra = exc.code, {"error": str(exc)}, None
        except (OSError, sqlite3.Error) as exc:
            print(f"hata: {type(exc).__name__}: {exc}", flush=True)
            code, payload, extra = 503, {"error": "Veritabanına erişilemedi"}, None
        self._send(code, payload, extra)

    def _dispatch(self, method, parts, query):
        n = len(parts)
        if method == "GET":
            if parts == ["data"]:
                body, etag = current_data()
                if etag in (self.headers.get("If-None-Match") or ""):
                    return 304, b"", {"ETag": etag}
                return 200, body, {"ETag": etag}
            if parts == ["saglik"]:
                return 200, health(), None
            if parts == ["ben"]:
                who = self._user()
                return 200, {"email": who or None,
                             "duzenleyebilir": bool(who) and (who in EDITORS or (VERIFIER is None and bool(DEV_EMAIL)))}, None
            if parts == ["sema"]:
                return 200, schema_info(), None
            if n == 2 and parts[0] == "tablo":
                if not self._user():
                    raise ApiError(401, "Oturum bulunamadı; sayfayı yenileyin")
                return 200, list_rows(table_key(parts[1])), None
            if parts == ["gecmis"]:
                self._editor()
                key = (query.get("tablo") or [None])[0]
                if key:
                    table_key(key)
                try:
                    limit = int((query.get("limit") or ["100"])[0])
                except ValueError:
                    raise ApiError(400, "Geçersiz limit")
                return 200, history(key, limit), None
        elif method == "POST":
            if n == 2 and parts[0] == "tablo":
                who = self._check_write()
                row = create(table_key(parts[1]), self._body().get("degerler"), who)
                self.log_message("ekle %s/%s (%s)", parts[1], row["id"], who)
                return 201, row, None
            if n == 3 and parts[0] == "gecmis" and parts[2] == "geri-al" and parts[1].isdigit():
                who = self._check_write()
                res = undo(int(parts[1]), who)
                self.log_message("geri al %s (%s)", parts[1], who)
                return 200, res, None
        elif method == "PUT":
            if n == 3 and parts[0] == "tablo" and parts[2].isdigit():
                who = self._check_write()
                body = self._body()
                row = update(table_key(parts[1]), int(parts[2]), body.get("degerler"), body.get("onceki"), who)
                self.log_message("degistir %s/%s (%s)", parts[1], parts[2], who)
                return 200, row, None
        elif method == "DELETE":
            if n == 3 and parts[0] == "tablo" and parts[2].isdigit():
                who = self._check_write()
                res = delete(table_key(parts[1]), int(parts[2]), self._body().get("onceki"), who)
                self.log_message("sil %s/%s (%s)", parts[1], parts[2], who)
                return 200, res, None
        raise ApiError(404 if method == "GET" else 405, "Bulunamadı")

    def do_GET(self):
        self._handle("GET")

    def do_HEAD(self):
        self._handle("GET")

    def do_POST(self):
        self._handle("POST")

    def do_PUT(self):
        self._handle("PUT")

    def do_DELETE(self):
        self._handle("DELETE")

    def log_message(self, fmt, *args):
        if self.command in ("GET", "HEAD") and self.path.startswith(PREFIX + "saglik"):
            return
        print("%s %s" % (self.headers.get("X-Forwarded-For") or self.client_address[0], fmt % args), flush=True)


def main(argv):
    if len(argv) in (3, 4) and argv[1] == "ice-aktar" and (len(argv) == 3 or argv[3] == "--zorla"):
        try:
            import_data(argv[2], force=len(argv) == 4)
        except (ValueError, OSError, sqlite3.Error) as exc:
            sys.exit(f"içe aktarma BAŞARISIZ, veritabanı değişmedi: {exc}")
    elif len(argv) == 2 and argv[1] == "sun":
        if VERIFIER is None and not DEV_EMAIL:
            print("UYARI: KLIP_ACCESS_TEAM/KLIP_ACCESS_AUD yok; düzenleme kapalı", flush=True)
        if VERIFIER is None and DEV_EMAIL:
            if LISTEN[0] not in ("127.0.0.1", "localhost"):
                sys.exit("KLIP_DEV_EMAIL yalnızca KLIP_LISTEN=127.0.0.1:<port> ile kullanılabilir")
            print(f"GELİŞTİRME KİPİ: kimlik doğrulaması yok, herkes {DEV_EMAIL}", flush=True)
        if DEV_EMAIL and VERIFIER is not None:
            sys.exit("KLIP_DEV_EMAIL ile KLIP_ACCESS_AUD birlikte kullanılamaz")
        migrate()
        print(f"klip-api {LISTEN[0]}:{LISTEN[1]}; veritabanı {DB}; düzenleyici sayısı {len(EDITORS)}", flush=True)
        ThreadingHTTPServer(LISTEN, Handler).serve_forever()
    else:
        sys.exit(__doc__)


if __name__ == "__main__":
    main(sys.argv)
