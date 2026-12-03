# ikas Builders Soruları

ikas geliştiricileri ve partnerleri için soru-cevap arşivi. Sorular ve yanıtlar bu reponun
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
- Ana sayfa: arama kutusu (başlık, soru ve yanıt içinde; Türkçe karakter ve büyük/küçük harf
  duyarsız), konu filtreleri, soru listesi. Arama ve filtre adres çubuğuna yansır
  (`?q=webhook&konu=Webhook`), bağlantı olarak paylaşılabilir.
- Her soru kendi sayfasında: `q/<numara>-<başlık>/`. Başlık değişse de çalışan kısa adres: `q/<numara>/`.
- Bağımlılık: yalnızca `marked`. Arayüz düz HTML/CSS/JS, açık ve koyu tema sistem ayarını izler.

```
scripts/build.mjs      veriyi çeker, sayfaları üretir
scripts/serve.mjs      dist/ klasörünü yerelde sunar
src/style.css          stil
src/app.js             ana sayfadaki arama ve filtre
.github/workflows/pages.yml
```

### GitHub Actions

`.github/workflows/pages.yml`; tartışma veya yorum eklenip değiştiğinde, `main`'e push'ta ve elle
(`workflow_dispatch`) çalışır. Siteyi derler ve `actions/deploy-pages` ile yayınlar.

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
