# ikas Builders Soruları

ikas Builders topluluğunun soru-cevap arşivi. Sorular ve yanıtlar bu reponun
[GitHub Discussions](https://github.com/ikascom/builders-questions/discussions) bölümünde tutulur;
bu repo onlardan aranabilir, sade bir statik site üretir. Kapanan ikas Builders Slack kanalının
yerini Discussions ve bu site alır.

## Soru sormak

1. [Discussions → Q&A](https://github.com/ikascom/builders-questions/discussions/new?category=q-a) kategorisinde yeni bir tartışma açın.
2. Başlığa tek bir soru yazın; açıklamaya bağlamı ekleyin (ne denediniz, hata mesajı, ilgili API/komut).
   Mağaza adı, token, müşteri verisi gibi gizli bilgileri paylaşmayın.
3. Bir yanıt sorunu çözdüğünde **Mark as answer** ile işaretleyin.

Yalnızca **Q&A** kategorisinde olan ve **kabul edilmiş yanıtı** bulunan sorular sitede görünür.
Konu etiketleri (Admin API, Studio Kod Modu, Webhook…) sitedeki filtreleri oluşturur.

## Site nasıl üretilir

- `scripts/build.mjs`, GitHub GraphQL API'den tartışmaları çeker, soru ve yanıtları Markdown'dan
  HTML'e çevirir (`marked`; ham HTML çalıştırılmaz, metin olarak gösterilir) ve `dist/` klasörüne yazar.
- Liste sayfaları: 20'şer soruluk statik sayfalar (`/`, `/sayfa/2/`, …); JavaScript olmadan da gezilebilir.
  Ana sayfada yanıtların tamamı değil, yalnızca başlık ve kısa özet yer alır.
- Arama ve konu filtreleri tüm soruları kapsar: derlemede üretilen `search-index.json` ilk
  etkileşimde yüklenir; arama Türkçe karakter ve büyük/küçük harf duyarsızdır, sonuçlar da sayfalanır.
  Arama, filtre ve sonuç sayfası adres çubuğuna yansır (`?q=webhook&konu=Webhook&s=2`), bağlantı olarak paylaşılabilir.
- Her soru kendi sayfasında, sohbet görünümünde: soru "Builder"dan, yanıt "ikas"tan gelen bir mesaj.
  Adres `q/<numara>-<başlık>/`; başlık değişse de çalışan kısa adres `q/<numara>/`.
- Bağımlılık: yalnızca `marked`. Arayüz düz HTML/CSS/JS. Tema ilk açılışta sistem ayarını izler;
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

Yayın varsayılan olarak **kapalıdır**. Açmak için repo sahibi:

1. Repo public olduktan sonra *Settings → Pages → Source: GitHub Actions* seçer.
2. *Settings → Secrets and variables → Actions → Variables* altında `PAGES_ENABLED` = `true` ekler.

Bu ikisi yapılana kadar iş akışı yalnızca derleme yapar, bir şey yayınlamaz.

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
