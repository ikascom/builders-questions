# Geliştirme

Site, bu reponun Discussions bölümündeki Soru-Cevap kategorisinden statik olarak üretilir
ve GitHub Pages'te yayınlanır.

```sh
npm ci
GITHUB_TOKEN=$(gh auth token) npm run build   # dist/ klasörünü üretir
npm run serve                                  # http://localhost:4000/
npm run test:security                          # güvenlik testi
```

Değişiklikler `main` dalına alındığında ve tartışmalar güncellendiğinde site otomatik yeniden yayınlanır.
