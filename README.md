# Langırt Ekonomi

Ofis langırt ligi + kapalı bir oyun ekonomisi: kura, canlı maç kaydı, istatistikler, coin ile iddia; dolar ve kur, borsa, Merkez Bankası, vergi ve Sosyal Fon. Android uygulaması (APK) olarak çalışır; tüm veriler ücretsiz bir Supabase sunucusunda tutulur ve herkesin telefonunda anlık görünür.

## Ekonomi

- **Kapalı defter**: Her coin hareketinin karşı hesabı vardır: başka bir kullanıcı ya da bir kurum (Hazine, İddaa A.Ş., Langırt Bankası, Sosyal Fon, Borsa piyasa yapıcı, Döviz bürosu). Toplam coin = kullanıcılar + kurumlar = Merkez Bankası'nın bastığı toplam. Para yalnızca Hazine açık verince basılır; bu da enflasyonun kaynağıdır (`system_transactions`'ta kayıtlı).
- **Mevki değişimi ve oranlar**: Mevki sadece **devre arasında** (ilk yarı bitti, ikinci yarı başlamadan) ve takım başına bir kez değiştirilebilir; devre arasında değiştirilmezse maç sonuna kadar değişiklik yapılamaz. Buna göre maç sonucu, skor ve gol pazarlarında ilk yarı girilen mevkilerle, ikinci yarı takımın kendisi için en iyi dizilişiyle fiyatlanır (kötü başlayan kadronun ilk yarıdaki dezavantajı orana yansır, ikinci yarıda düzeltme ihtimali de). Oyuncu gol bahisleri mevkiye bağlıdır ("Okan kaleciyken gol atar"): sadece o mevkideyken atılan goller sayılır; kalecide başlayıp forvete geçerek bahsi kazanmak mümkün değildir. Bu pazarlarda alt ve "atamaz" tarafı kapalıdır.
- **İddaa kasası zarar etmez**: 50.000 coin sermayeli şirkettir. Bir seçeneğe para yığıldıkça onun oranı düşer, diğerleri yükselir. Tek seçenekte kasanın olası kaybı sermayesinin %5'ini, bir maçta %15'ini geçemez. Kupon başına üst sınır 500 coin (kombine 100 / en fazla 3.000 ödeme, futbol 300 / 5.000). Futbolda bir maçın en kötü sonucunda kasanın olası kaybı sermayenin %10'unu, bütün açık futbol kuponlarınınki %30'unu geçemez (kombinede diğer maçlar tutmuş sayılır); oranlar gerçek bahis şirketlerinden gelir, değişmez. Futbol kazancına da %10 stopaj. Oran değiştiyse kupon "oran değişti" der. Kupon maç başlamadan iptal edilebilir, ama sadece o bahis türüne sizden sonra kimse kupon yapmadıysa (iptal oranları tam eski haline döndürür; "büyük bas, karşıdan şişmiş oran al, ilkini iptal et" yapılamaz). İptal edilen kupon görev ve şike bildirme hakkına sayılmaz. Haftalık kâr fazlasının yarısı Sosyal Fon'a, yarısı Hazine'ye gider; sermayenin altına düşerse Hazine destekler.
- **Dolar ve kur**: Toplam dolar sabit $10.000, döviz bürosunda. Kur = büronun coin'i / doları; dolar alındıkça yükselir, satıldıkça düşer, %1 komisyon. Mülkler dolarla alınır, kira coin ödenir ve kurla artar.
- **Merkez Bankası** (her pazartesi, uygulamayı ilk açan tetikler): TÜFE (yarısı kur, yarısı basılan toplam para; para basılmadıkça ve kur sabitken 100) ölçülür; enflasyon + %0,5 politika faizi olur. Banka kredi/mevduat faizleri buna göre ayarlanır; mevduata ödenen faiz kredilerden alınan faizin %80'ini geçemez, bankada mevduatların %20'si karşılık olarak durur.
- **Vergi ve Sosyal Fon**: Haftalık servet vergisi net varlık üzerinden kademeli: 0–5.000 %0, 5.000–20.000 %1, 20.000–50.000 %2, üstü %3. Kazanan kupon kârı, kira ve hisse satış kârından %10 stopaj. Fon her pazartesi dağıtılır: yarısı herkese eşit, yarısı net varlığı medyanın altındakilere. Gini katsayısı her gün ölçülür.
- **Borsa**: 6 sanal şirket ve her oyuncu için bir hisse, her birinde 1.000 lot. Fiyat = temel değer × (0,6 + 0,8 × halktaki lot / 1.000). Oyuncu hissesi galibiyette %4, beraberlikte %1 artar, mağlubiyette %3 düşer, her gol +%1; haftada hiç oynamazsa %2 erir. **300 sınırı**: fiyatı 300'ü bir kez geçen oyuncu hissesi kalıcı olarak (300'ün altına düşse bile) şu kurallara geçer: galibiyet +%3, beraberlik +%1, mağlubiyet −%4, kaleden attığı gol +%1,5, forvetten attığı gol +%0,5, takımın yediği gol başına −%0,25 (yüzdeler toplanır); maçlardan gelen yükseliş günde en fazla +%10. Geçişte 300'ü aşan hisseler 300'e indirildi; oyuncu maçtayken işleme kapanır. Şirketler her gün haberle oynar (Dolar Holding kurla, İddaa A.Ş. kasayla birlikte), haftalık temettü öder. Kişi başı hissenin en fazla %20'si. Yeşil/kırmızı mum grafikler (15 dk / saat / gün), oyuncu maçları işaretli.
- **Oyuncu kariyeri ve kafa kafaya**: Lig → İstatistik → Oyuncular'da bir oyuncuya dokununca kariyer sayfası açılır: özet (seri, en iyi ortak, form grafiği), ortaklar, rakipler, rozet duvarı (haftalık/aylık ödüller, rekorlar), maçlar, hisse fiyatı. "Kafa kafaya" iki oyuncunun karşılaşmalarını ve aynı takımdaki başarısını gösterir.
- **Akıllı bildirimler**: Profil → Bildirimler'den tür tür açılıp kapanır: bahisler açıldı, maç sonucu, para geldi, tapu teklifi, hisse hareketi (günde %5+), pazartesi bülteni, banka uyarıları. Her bildirim bir kez gider (`push_log`).
- **Görünüm**: Profil → Görünüm'den koyu/aydınlık/telefona göre tema ve kişi rengi (listelerde, grafiklerde, avatar).
- **Zenginler listesi ve bülten**: Ekonomi → Zenginler'de herkes net varlığına göre sıralanır (kalemleri ve günlük net varlık grafiğiyle, 7 günlük değişim). Her pazartesi haftalık işlemlerden sonra herkese kişisel bülten bildirimi gider: enflasyon, faiz, kur, ödenen vergi, Sosyal Fon payı, temettü, net varlık değişimi, sıralama, haftanın yıldız hissesi. Aynı özet Ekonomi → Özet'te de görünür.
- **Gelir**: Maç ücreti (katılım 10, galibiyet +20, beraberlik +15; TÜFE'ye endeksli, admin ayarlar), günlük 3 görev (25–150 coin), kira, temettü, Sosyal Fon payı.

## Nasıl çalışır

- **Maç**: 4 oyuncu seçilir. Kura (veya elle dizme) ile Mavi ve Kırmızı takımlar, kaleci ve forvetler belirlenir. Kura, daha önce birlikte çok oynamış ikilileri daha az eşleştirir. Maç 3'er dakikalık iki yarıdır; süre bitince **son top** oynanır ve gelen gol yarıyı bitirir. Her takım devre arasında bir kez mevki değiştirebilir.
- **Onay**: Biten maç, kaydeden kişi tarafından onaya gönderilir. Admin onaylamadan maç istatistiklere girmez, kuponlar sonuçlanmaz. Admin gerekirse golleri düzeltir, maçı reddeder (bahisler iade edilir) veya "onayla, bahisleri iade et" der.
- **Bahis**: Kadro kesinleşince ("Oranları çıkar, bahsi aç") oranlar sunucuda hesaplanır ve sabitlenir. "Maçı başlat" ile bahisler kapanır. Her yeni hesap admin onayıyla 1000 coin alır. En az bahis 2 coin, en fazla 500 coin. Maçta oynayanlar kendi maçlarında sadece kendi lehlerine, beraberliğe ve rakibin golüne (rakip oyuncu veya rakip takım) alt bahis yapabilir; rakibe üst oynanamaz.
- **Pazarlar**: Maç sonucu (1-X-2), çifte şans, ilk yarı sonucu, ikinci yarı sonucu, ilk yarı / maç sonucu (İY/MS), toplam gol alt/üst, takım gol sayısı alt/üst, ilk yarı alt/üst, karşılıklı gol, oyuncu gol atar, oyuncu gol sayısı alt/üst, ilk golü atan. Aynı maça istenen sayıda kupon yapılabilir.
- **Maç ücreti**: Onaylanan her maçta oynayan 4 kişiye katılım ücreti, beraberlikte herkese, galibiyette kazanan iki oyuncuya ek ücret (varsayılan 10 / +15 / +20, TÜFE'ye endeksli). Reddedilen veya iptal edilen maçta ücret yok.
- **Kombine kupon**: Bültende **Kombine** seçilip aynı maçtan farklı bahis türlerinden 2–6 seçim tek kupona eklenir; hepsi tutarsa kazanır. Seçimler birbirine bağlı olduğundan (ör. "Mavi kazanır" ve "Okan 3+ gol") oran, tekli oranların çarpımı değildir: maç açılırken modelin belirsizlik örnekleri saklanır, kombine oranı tekli oranlarla aynı kurallarla 20.000 kez simüle edilen maçlarda seçimlerin birlikte tutma oranından %10 kasa payıyla hesaplanır (en fazla 100). Bir seçim kaybederse kupon kaybeder; hiç kaybeden yokken bir seçim iade olursa kuponun tamamı iade edilir. Maçtaki oyuncular için her seçimde "kendi lehine" kuralı geçerlidir. **Oyuncu gol bahsi içeren kombine** (ör. "Okan kaleciyken 2,5 üstü + Mavi kazanır"): takımlar devre arasında mevki değiştirip değiştirmemeye ilk yarıyı görerek karar verebildiği için ikinci yarı 4 durumda (kimse değiştirmez / Mavi / Kırmızı / ikisi) simüle edilir; ilk yarı durumu aynı olan maçlarda kupona en uygun karar alınır. Böylece takım ne yaparsa yapsın kombine oranından avantaj sağlayamaz; bu kuponların oranı biraz daha düşüktür. Oyuncu bahsi olmayan kombineler tekli oranlarla aynı varsayımla (ikinci yarı en iyi diziliş) hesaplanır. Bu güncellemeden önce açılmış maçlarda kombine yoktur.
- **Oyuncu onayı ve şike**: Maç onaya gönderilince maçtaki oyuncular (hesabı olanlar) Maç sekmesinden sonucu onaylar ya da itiraz eder; itirazda şike yapan oyuncu ve kısa not girilebilir. 4 kişiden en az 3 onay gerekir (hesaplı oyuncu azsa ¾'ü); bu sayıya artık ulaşılamıyorsa maç kendiliğinden iptal olur, kuponlar iade edilir. Maça kupon yapanlar da "Şike bildir" ile bildirir (oy sayılmaz). Admin onay ekranında oyları ve bildirimleri görür; onay tamamlanmadan ancak "Yine de onayla" ile onaylar. **Şike kararı**: maç iptal, bütün kuponlar iade, şikeciden ceza (varsayılan 1000 coin, bakiyesi kadar), sıralamada ve profilde "şike" rozeti. İkinci karardan itibaren her kararda o oyuncunun oynadığı sonraki 3 maç bahise kapalı açılır.
- **Şeffaflık**: Maç bitene kadar herkes sadece kendi kuponunu görür (admin dahil). Maç bitince (onaya gönderilince) o maçın bütün kuponları **Kuponlar → Herkes** bölümünde görünür. **Lig → Sıralama**'da bir kişiye dokunulunca onun tüm kuponları ve net kâr/zararı açılır.
- **İlk yarıyı bitir**: Son top golü düdükle aynı anda girilirse saat tekrar son topa düşebilir. Bu durumda maçı yöneten kişi **İlk yarıyı bitir** ile yarıyı elle kapatır. İkinci yarı başlamadan **Yanlışlıkla bitti, ilk yarıya geri dön** ile geri alınabilir.
- **Emlak**: Dolarla 13 kattaki 36 yer satın alınır: Otopark'tan ($15) Patron Odası'na ($125), çatının üstünde Teras'tan ($250) Mars Genel Merkezi'ne ($2.655); her yeni kat bir öncekinin 1,35 katı. Bir katın bütün mülklerine ilk kez sahip olan, katın dolar fiyatının %10'unu o günkü kurla coin olarak bir kez alır. **Tapu**: mülk sahibi mülkünü belli bir kişiye ya da herkese istediği fiyata satışa çıkarır, alıcı kabul edince dolar ve mülk (geliştirmeleriyle) el değiştirir. Admin bir maçı onayladığında her mülk sahibine kira ödenir; maçta oynamak gerekmez. Bir renk grubunun tamamı aynı kişideyse kiralar ×1,5. Mülk üç kez geliştirilebilir (kira ×1,6 / ×2,3 / ×3,2). Bankaya satış harcanan doların %70'ini geri verir. Kişi başı en fazla 4 mülk. Ayrıca bir oyuncuya 3.000 coin'e sponsor olunur: o oyuncu her kazandığında 60, berabere kaldığında 20 coin gelir (kişi başı en fazla 2). Admin, **Kullanıcılar** bölümündeki **kira çarpanı** ile tüm emlak gelirini artırıp azaltabilir veya durdurabilir.
- **Rekorlar**: Bir maçta en çok gol atan oyuncu ve ikili, en farklı galibiyet, en az gol yiyen ikili (kaleciye ek ödül) ve en uzun galibiyet serisi. Rekoru geçen 2500 coin alır (ikililerde ikisi de; en az gol yiyen ikilide kaleciye ek 2500). Ligin ilk 20 onaylı maçında kırılan rekorlar taban sayılır ve ödenmez (yeni ligde ilk maçlarda her şey rekor olacağı için; `app_settings.achievements_warmup`). **Lig → Rekorlar**.
- **Haftalık ve aylık ödüller** (**Lig → Ödüller**): Onaylı maçlardan, İstanbul saatine göre. Hafta pazartesi–cuma (ilk hafta 7 Aralık), ay takvim ayı (ilk ay Aralık). İlk üçe: kazanma yüzdesi hafta 1000/500/250, ay 3000/2000/1000; dakika başı gol (mevki fark etmez) hafta 500/250/150, ay 1500/1000/500; kalede dakika başı en az gol yiyen hafta 500/250/150, ay 1500/1000/500. Kalecide o mevkide en az 30 dk (hafta) / 60 dk (ay); kazanma yüzdesi ve golde en az 5 maç (hafta) / 15 maç (ay) gerekir (`app_settings.period_awards`). Dönem bitince ve o dönemin bütün maçları sonuçlanınca bir kez ödenir.
- **Banka** (**Ekonomi → Banka**): Kredi limiti 500 coin taban + mülk ve sponsorluk değerinin yarısı, kredi notuna göre çarpılır. Faiz ve eşit taksit, onaylanan her maçta işler (kişi oynamasa da); taksit bakiyeden, yetmezse mevduattan alınır. Üst üste 3 taksit ödenemezse banka en ucuz mülke el koyar (%70 değer); gecikme kapanana kadar kupon, emlak, mevduat ve transfer kapalıdır, sıralamada "batık" görünür. Mevduat maç başı faiz kazanır. Kullanıcılar birbirine coin gönderebilir (kredisi olan, borcunu karşılayacak kadar parası kalacak şekilde). Admin faizleri ve taban limiti **Kullanıcılar → Banka** bölümünden ayarlar. Sıralamadaki **Kasa** net varlıktır: bakiye + mevduat − kredi borcu.
- **Futbol**: Gerçek maçlar (varsayılan: Süper Lig, Premier Lig, La Liga, Serie A, Bundesliga) ve bahis sitelerinin ortalama oranları: maç sonucu 1-X-2 ve 2,5 alt/üst. Tek maç veya 12 maça kadar kombine kupon yapılır; kupon, maçların hepsi tutarsa kazanır. Ertelenen maç (3 gün içinde sonuç yoksa) oran 1 sayılır. Sonuçlar maç bittikten birkaç saat içinde kendiliğinden işlenir.

### Oranlar nasıl hesaplanır

Futbol bahis modellerinin (Maher, Dixon-Coles) temeli olan Poisson süreci 2'ye 2 langırta uyarlandı:

- Her oyuncunun ayrı ayrı **forvet hücum, kaleci hücum, forvet savunma, kaleci savunma** gücü ve bir **genel** gücü vardır. Ayrıca her ikilinin bir **uyum** puanı vardır. Kimin hangi mevkide iyi olduğu ve hangi ikililerin iyi anlaştığı ayrı ayrı öğrenilir.
- Her golün kimin hangi mevkideyken, hangi kaleciye karşı ve kaçıncı saniyede atıldığı kaydedilir. Son top golleri ayrıca "kim önce atar" yarışı olarak modele girer.
- Eski maçların ağırlığı 120 günde yarıya iner; son form daha çok etkiler.
- Az veride model temkinlidir. Parametrelerin belirsizliği (Bayesçi Laplace yaklaşımı) hesaba katılır ve oranlar dengeye yakın kalır. Veri biriktikçe gerçek farklar ortaya çıkar.
- Skor dağılımı tam (kesin) olarak hesaplanır. Tüm pazarlar aynı dağılımdan okunduğu için birbiriyle tutarlıdır.
- Kasa payı %7'dir ve "güç yöntemi" ile dağıtılır: marj, gerçek bahis şirketlerindeki gibi sürprizlere daha çok yüklenir. Oranlar hep aşağı yuvarlanır. %95'ten olası sonuçlar bahse kapalıdır. Böylece hiçbir oran, modelin adil oranının üstüne çıkmaz.

Maç ekranındaki "Oranlar nasıl çıktı?" bağlantısı her maç için beklenen skoru, oyuncuların o mevkideki gücünü ve ikili uyumunu gösterir.

## Kurulum (bir kez, ~15 dakika)

### 1. Supabase projesi

1. [supabase.com](https://supabase.com) adresinde ücretsiz hesap açın ve **New project** oluşturun. Bölge olarak **Frankfurt (eu-central-1)** seçin.
2. Projeyi oluştururken belirlediğiniz **Database Password**'ü bir yere not edin.
3. **Authentication → Sign In / Providers → Email** bölümünde **Confirm email** seçeneğini **kapatın** ve kaydedin. Giriş kullanıcı adıyla yapıldığı için e-posta doğrulaması kullanılmaz.
4. Proje adresinizdeki kimliği not edin: `https://BURASI.supabase.co`. Bu değer **Project Settings → General → Project ID** altında da görünür.
5. Sağ üstteki profil menüsünden **Account → Access Tokens → Generate new token** ile bir erişim anahtarı oluşturun.

### 2. GitHub ayarları

Repo sayfasında **Settings → Secrets and variables → Actions → New repository secret** ile şu üç değeri ekleyin:

| Ad | Değer |
| --- | --- |
| `SUPABASE_ACCESS_TOKEN` | 1.5'teki erişim anahtarı |
| `SUPABASE_PROJECT_REF` | 1.4'teki proje kimliği |
| `SUPABASE_DB_PASSWORD` | 1.2'deki veritabanı şifresi |
| `ODDS_API_KEY` | (İsteğe bağlı, Futbol sekmesi için) [the-odds-api.com](https://the-odds-api.com) ücretsiz paket anahtarı |

Sonra **Actions → Yayınla → Run workflow** ile çalıştırın; sonraki her `main` gönderiminde de kendiliğinden çalışır. Sırasıyla şunlar yapılır:

1. Tüm testler çalışır.
2. Veritabanı ve sunucu fonksiyonları Supabase'e yüklenir.
3. APK derlenir ve sabit bir linke yüklenir:

```
https://PROJE_KIMLIGI.supabase.co/storage/v1/object/public/app/langirt-ekonomi.apk
```

Link, Actions çalışmasının özet sayfasında da yazar. Bu linki ofis grubuna atmanız yeterli.

**Güncellemeler kendiliğinden gelir.** Arayüz ve özellik değişiklikleri APK kurmadan telefonlara iner: uygulama açılınca veya öne gelince yeni paketi arka planda indirir, kullanıcı uygulamadan çıkınca (ya da açılışın ilk saniyelerinde) geçer. Yeni paket açılmazsa uygulama kendiliğinden önceki sürüme döner. Sadece Android tarafı değişirse (yeni eklenti, izin) yeni APK yayınlanır ve uygulama "Yeni sürüm hazır" diye haber verir; bu nadiren olur.

### iPhone (web sürümü)

iPhone'a APK kurulamaz. Aynı uygulama web sürümü olarak Cloudflare Pages'te ücretsiz yayınlanır.

1. [Cloudflare](https://dash.cloudflare.com/sign-up)'de ücretsiz hesap açın.
2. Account ID'yi alın: panel adresindeki 32 karakterlik kod.
3. **My Profile → API Tokens → Create Custom Token** ile bir anahtar oluşturun. Yetki olarak **Account → Cloudflare Pages → Edit** verin.
4. GitHub secret olarak `CLOUDFLARE_ACCOUNT_ID` ve `CLOUDFLARE_API_TOKEN` ekleyin.

Sonraki yayında adres `https://langirt-ekonomi.pages.dev` olur. iPhone'da bu adres **Safari**'de açılır, sonra **Paylaş → Ana Ekrana Ekle** seçilir. Uygulama ikonuyla tam ekran açılır. Hesaplar ve veriler Android ile ortaktır, güncellemeler kendiliğinden gelir.

### 3. İlk açılış

1. **Önce siz** uygulamayı kurup **Hesap aç** ile kayıt olun. İlk açılan hesap otomatik olarak **admin** olur ve 1000 coin alır.
2. Diğerleri kayıt olur. **Profil → Admin paneli → Kullanıcılar** bölümünden onaylarsınız; onaylanan hesaba 1000 coin yüklenir.
3. Uygulaması olmayan oyuncuları **Admin paneli → Oyuncular** bölümünden ekleyebilirsiniz. Bu kişiler sonradan hesap açarsa, onaylarken mevcut oyuncu profiline bağlarsınız ve istatistikleri korunur.

### Bildirimler

Bildirimler **sadece Android uygulamasına** gider; iPhone/web sürümüne gitmez. Bahisler açılınca maçta oynamayan herkese bildirim gider. Maç onaylanınca herkese skor, kupon yapanlara kupon sonucu, oynayanlara maç ödülü bildirilir. Herkes **Profil → Bildirimler** bölümünden bildirimleri açar.

Kurulum için [Firebase](https://console.firebase.google.com)'de proje açılır ve `com.langirt.ekonomi` paket adıyla Android uygulaması eklenir. Sonra iki GitHub secret eklenir: `google-services.json` dosyasının içeriği `GOOGLE_SERVICES_JSON` olarak, **Project settings → Service accounts → Generate new private key** dosyasının içeriği `FIREBASE_SERVICE_ACCOUNT` olarak.

### Kim neyi görür (sadece admin)

**Admin paneli → Kullanıcılar → kişi → Erişim** bölümünden her kullanıcı için ayar yapılır:

- **Her şeyi:** Her şeyi görür. Bildirim açık veya kapalı seçilebilir.
- **Canlı hariç:** Açık bahisleri, oynanan ve onay bekleyen maçları görmez. Sadece onaylanmış sonuçları ve istatistikleri görür, bildirim almaz.
- **Hiçbir maçı:** Hiçbir maçı, istatistiği, kuponu ve sıralamayı görmez. Uygulamada sadece kendi hesabını görür, bildirim almaz.

Kural sunucuda uygulanır; uygulama kurcalansa da veri görünmez. Kişi kendi ayarını göremez. Kısıtlı biri bir maçta oynarsa o maçı görür. Yeni hesap onaylanırken de seviye seçilebilir.

### Futbol bülteni

Oranlar [The Odds API](https://the-odds-api.com) ücretsiz paketinden gelir (ayda 500 kredi). Anahtar `ODDS_API_KEY` adıyla GitHub secret olarak eklenir; yayınlama sırasında sunucuya aktarılır. Ayrı bir zamanlayıcı yoktur: biri Futbol sekmesini açtığında sunucu, son güncellemeden 20 saat geçmişse oranları yeniler, sonucu bekleyen kupon varsa skorları çeker (lig başına en fazla 3 saatte bir). Her lig günde 2 kredi, skor sorgusu 2 kredi harcar; 5 lig ayı rahat çıkarır. Admin, Futbol sekmesinin altında kalan krediyi görür, **Şimdi yenile** der ve ligleri seçer. Kredi 30'un altına inince oranlar yenilenmez, sadece kuponlar sonuçlandırılır.

## Bilinmesi gerekenler

- **Ücretsiz plan**: Supabase ücretsiz projesi 7 gün hiç kullanılmazsa uykuya geçer. Uyanması için Supabase panelinden **Restore** demek yeterlidir; veriler kaybolmaz.
- **Şifremi unuttum**: Admin, **Kullanıcılar** bölümünden kişiye yeni şifre verebilir.
- **Coin tanımlama**: Admin, **Kullanıcılar** bölümünden herkese aynı anda coin verebilir veya tek bir hesaba coin ekleyip düşebilir. Admin panelinin üstünde kasa kârı görünür. Her hareket hesabın "Hesap hareketleri" listesinde görünür.
- **APK imzası**: Güncellemelerin eski sürümün üstüne kurulabilmesi için tüm derlemeler `android/app/langirt.keystore` ile imzalanır. Bu dosya Play Store için değildir; sadece ofis içi dağıtım içindir.
- **Admin**: Sadece ilk kayıt olan hesaptır. Admin yetkisini başka hesaba taşımak için Supabase SQL Editor'de şunu çalıştırın:
  `update profiles set is_admin = false; update profiles set is_admin = true where username = 'yeni_admin';`

## Geliştirme

```bash
npm install
cp .env.example .env.local   # Supabase URL ve anon key
npm run dev                  # tarayıcıda http://localhost:3000
npm test                     # oran motoru testleri
PGTEST_HOST=/tmp PGTEST_PORT=5432 npm test   # + veritabanı testleri (yerel Postgres gerekir)
```

Klasör yapısı:

- `supabase/functions/_shared`: Oyun mantığı, model, oranlar ve bahis kuralları. Hem uygulama hem sunucu aynı kodu kullanır.
- `supabase/migrations`: Veritabanı, güvenlik kuralları ve tüm para işlemleri (SQL).
- `supabase/functions/create-match`: Oranları hesaplayıp maçı açan sunucu fonksiyonu.
- `supabase/functions/sports-sync`: Futbol bültenini ve skorları çeken, kuponları sonuçlandıran sunucu fonksiyonu.
- `src`: Mobil arayüz (React).
- `tests`: Model simülasyon testleri, veritabanı kural testleri ve uçtan uca arayüz testleri (`tests/e2e`).
