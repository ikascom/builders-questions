# ikas Builders Soruları

ikas Builders topluluğunun soru-cevap arşivi. Sorular ve yanıtlar bu (private) reponun
GitHub Discussions bölümünde tutulur; bu repo onlardan aranabilir, sade ve **salt okunur** bir statik
site üretir. Sitede soru sorma, yorum yazma ya da GitHub'a yönlendiren bağlantı yoktur.

## Soru sormak

Sorular dev@ikas.com üzerinden toplanır.

Sitede yalnızca **Q&A** kategorisinde olan, **kabul edilmiş yanıtı** bulunan ve yanıtı repo ekibinden
(owner, member, collaborator) gelen sorular görünür. Konu etiketleri (Admin API, Studio Kod Modu,
Webhook…) sitedeki filtreleri oluşturur. Yanıtlardaki bu reponun tartışma bağlantıları
(`…/discussions/12`) derlemede sitenin kendi soru sayfasına çevrilir; sitede karşılığı yoksa düz metin kalır.

## Site nasıl üretilir

- `scripts/build.mjs`, GitHub GraphQL API'den tartışmaları çeker, soru ve yanıtları Markdown'dan
  HTML'e çevirir (`marked`; ham HTML çalıştırılmaz, metin olarak gösterilir), sonucu `sanitize-html`
  ile izin listesine göre temizler ve `dist/` klasörüne yazar.
- Liste sayfaları: 20'şer soruluk statik sayfalar (`/`, `/sayfa/2/`, …); JavaScript olmadan da gezilebilir.
  Ana sayfada yanıtların tamamı değil, yalnızca başlık ve kısa özet yer alır.
- Arama ve konu filtreleri tüm soruları kapsar: derlemede üretilen `search-index.json` ilk
  etkileşimde yüklenir; arama Türkçe karakter ve büyük/küçük harf duyarsızdır, sonuçlar da sayfalanır.
  Arama, filtre ve sonuç sayfası adres çubuğuna yansır (`?q=webhook&konu=Webhook&s=2`), bağlantı olarak paylaşılabilir.
- Her soru kendi sayfasında, sohbet görünümünde: soru "Builder"dan, yanıt "ikas"tan gelen bir mesaj.
  Adres `q/<numara>-<başlık>/`; başlık değişse de çalışan kısa adres `q/<numara>/`.
- Bağımlılıklar: `marked` ve `sanitize-html` (sürümleri sabit). Arayüz düz HTML/CSS/JS. Tema ilk açılışta sistem ayarını izler;
  başlıktaki düğmeyle açık/koyu seçilebilir, seçim tarayıcıda saklanır (`src/site.js`).
- Kod blokları derleme sırasında vurgulanır (`scripts/highlight.mjs`: graphql, js/ts, json, bash, http);
  dil etiketi ve "Kopyala" düğmesi vardır. İstemcide vurgulama kodu çalışmaz.
- Öne çıkan sorular: `featured.json`'a tartışma numaraları yazılırsa (ör. `[12, 37, 41]`, en çok 4)
  ana sayfada arama kutusunun altında gösterilir. Liste boşsa bölüm görünmez.
- `src/assets/`: builders.ikas.com'daki resmi ikas Builders logoları ve favicon (olduğu gibi kopyalandı;
  `ikas-builders-mark.png`, `favicon.ico`'nun PNG'ye çevrilmiş halidir) ve
  [Geist](https://github.com/vercel/geist-font) yazı tipi (SIL OFL 1.1, `src/assets/fonts/OFL.txt`).

```
scripts/build.mjs      veriyi çeker, sayfaları üretir
scripts/serve.mjs      dist/ klasörünü yerelde sunar
scripts/security-test.mjs  XSS yükleri içeren örnek veriyle derleyip çıktıyı denetler
test/fixtures/         güvenlik testi verisi
src/style.css          stil
src/app.js             arama, konu filtresi, sonuç sayfalama
src/site.js            açık/koyu tema düğmesi, kod kopyalama
scripts/highlight.mjs  derleme sırasında sözdizimi vurgusu
src/assets/            logolar, favicon, Geist yazı tipi
featured.json          ana sayfada öne çıkan soru numaraları (boşsa gizli)
.github/workflows/pages.yml
```

### GitHub Actions

`.github/workflows/pages.yml`; tartışma veya yorum eklenip değiştiğinde, `main`'e push'ta ve elle
(`workflow_dispatch`) çalışır. Siteyi derler ve `actions/deploy-pages` ile yayınlar.
`main`'e açılan PR'larda yalnızca derleme kontrolü yapılır, yayın yapılmaz.

Yayın varsayılan olarak **kapalıdır**: `PAGES_ENABLED` repo değişkeni `true` olmadıkça iş akışı yalnızca
derleme yapar. Discussions reposu private kalacak; site ileride ayrı, public bir yerden yayınlanacak
(bu kurulum henüz yapılmadı).

İş akışı en az yetkiyle çalışır: derleme işi yalnızca `contents: read` ve `discussions: read` alır,
yayın yetkileri (`pages: write`, `id-token: write`) yalnızca yayın işindedir. Üçüncü taraf eylemler
commit SHA'sına sabitlenmiştir; tartışma metinleri hiçbir `run:` adımına aktarılmaz.

## Güvenlik

Tartışma içeriği (başlık, gövde, yanıt, etiket) güvenilmeyen girdi kabul edilir:

- Markdown'daki ham HTML metin olarak gösterilir; üretilen HTML `sanitize-html` ile izin listesinden
  geçer (betik, stil, iframe, form vb. ile `on*`/`style` öznitelikleri ve `javascript:`/`data:`/`vbscript:`
  adresleri atılır, görseller yalnızca `https`). Dış bağlantılar `rel="noopener noreferrer nofollow"` alır.
- Başlık, etiket ve tüm değerler HTML/öznitelik kaçışlıdır; arama dizini `<`, `>`, `&` içermez.
- İstemci betikleri `innerHTML` kullanmaz; sonuçlar DOM API'leriyle kurulur, `?konu=` bilinen konulara karşı doğrulanır.
- Her sayfada sıkı Content-Security-Policy (`script-src 'self'` + tema betiğinin hash'i, `style-src 'self'`,
  `object-src 'none'`, `base-uri 'none'`, `form-action 'none'`) ve referrer politikası vardır.

```sh
npm run test:security   # XSS yükleriyle derler, çıktıyı (ve Chrome varsa tarayıcıda) denetler
```

## Yerelde çalıştırma

Node.js 20 veya üstü ve repoyu okuyabilen bir GitHub token'ı gerekir
(tartışmaları okuma yetkisi yeterli; [GitHub CLI](https://cli.github.com/) ile giriş yaptıysanız `gh auth token`).

```sh
npm install
GITHUB_TOKEN=$(gh auth token) npm run build   # dist/ üretir, veriyi .cache/ altına kaydeder
npm run serve                                  # http://localhost:4000/
```

Tasarım üzerinde çalışırken her seferinde GitHub'a gitmemek için son çekilen veriyle derleyin:

```sh
npm run build:offline
```

Ortam değişkenleri: `GITHUB_REPOSITORY` (varsayılan `ikascom/builders-questions`), `QA_CATEGORY`
(varsayılan `q-a`), `SITE_URL` (verilirse canonical adresler, `sitemap.xml` ve `robots.txt` üretilir).
