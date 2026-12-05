# klip-info-creator

Metadata dosyasından (Excel/Word) klip açıklaması, etiket ve künye üretir. Dosyalar tarayıcıdan çıkmaz.

## Dallar

| Dal | Nerede | Veri |
| --- | --- | --- |
| `main` | GitHub Pages | Cloudflare Worker (Google Sheets) |
| `sunucu` | tb.sezerc.com/klip/ (Cloudflare Access arkasında) | sunucudaki SQLite veritabanı (`server/`) |

`sunucu` dalı Pages'e yansımaz. Pages kapatıldığında `sunucu` dalı `main`'in yerini alacak.
`main`'deki bir düzeltme sunucuda da isteniyorsa `sunucu` dalına birleştirilir (`git merge main`).

## Sunucu sürümü

- **Ön yüz:** `index.html` (Klip Info), `yonetim.html` (veri yönetimi: kayıt ekleme/düzenleme/silme, geçmiş, geri alma).
  Kütüphaneler CDN yerine `vendor/` altından sunulur; sürümler `package.json`'da sabit, bütünlük `package-lock.json`'da.
  Sayfalarda satır içi betik ve dış kaynak yoktur (sunucunun CSP'si yalnızca `'self'`e izin verir; `npm run build` denetler).
- **Veri servisi:** `server/app.py` (yalnızca Python standart kütüphanesi). `GET /klip/api/data` uygulamanın beklediği
  biçimde tüm veriyi döndürür; düzenleme uç noktaları ve ayrıntılar dosyanın başındaki açıklamada.
  Düzenleme yetkisi Cloudflare Access'in imzalı kimlik belgesiyle (JWT) doğrulanır; yetkili adresler sunucudaki
  ayar dosyasındadır (`KLIP_EDITORS`), depoda değil. Her değişiklik kim/ne zaman/önce/sonra olarak kaydedilir.
- **Yayın:** sunucu `sunucu` dalını çeker; Servis Paneli → Siteler → klip → Güncelle ön yüzü ve veri servisini birlikte derler.

## Yerelde çalıştırma

```sh
npm ci
# veri servisi (geliştirme kipi: kimlik doğrulaması yok, yalnızca 127.0.0.1)
KLIP_DB=data/klip.db python server/app.py ice-aktar <dışa-aktarım.json>
KLIP_DB=data/klip.db KLIP_LISTEN=127.0.0.1:8080 KLIP_DEV_EMAIL=gelistirici@yerel python server/app.py sun
# ön yüz (ayrı terminal): http://127.0.0.1:5173
npm run dev
```

Testler: `npm test` (veri servisi), `npm run check` (JS sözdizimi), `npm run build` (dağıtım çıktısı + CSP denetimi).
