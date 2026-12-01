import { LANGUAGE_NAME_TO_CODE_MAP, getCanonicalCode } from '../../../src/shared/config/languageConstants.js';

// Entries are keyed by canonical production detector codes, not provider lists.
const phrases = {
  ace: ['peu haba', 'Uroe nyoe, lon jak u blang.'],
  af: ['hallo', 'Die weer is vandag mooi en die voëls sing.'],
  sq: ['përshëndetje', 'Sot moti është i bukur dhe zogjtë këndojnë.'],
  am: ['ሰላም', 'ዛሬ አየሩ ጥሩ ነው እና ወፎቹ ይዘምራሉ።'],
  ar: ['مرحبا', 'الطقس جميل اليوم والطيور تغني في الحديقة.'],
  hy: ['բարև', 'Այսօր եղանակը գեղեցիկ է, և թռչունները երգում են։'],
  az: ['salam', 'Bu gün hava gözəldir və quşlar oxuyur.'],
  be: ['прывітанне', 'Сёння добрае надвор’е, і птушкі спяваюць.'],
  bn: ['নমস্কার', 'আজ আবহাওয়া সুন্দর এবং পাখিরা গান গাইছে।'],
  bg: ['здравей', 'Днес времето е хубаво и птиците пеят.'],
  my: ['မင်္ဂလာပါ', 'ဒီနေ့ ရာသီဥတုကောင်းပြီး ငှက်တွေ သီချင်းဆိုနေကြတယ်။'],
  ca: ['hola', 'Avui fa bon temps i els ocells canten al jardí.'],
  ceb: ['maayong buntag', 'Maayo ang panahon karon ug nag-awit ang mga langgam.'],
  'zh-cn': ['你好', '今天天气很好，鸟儿在花园里唱歌。'],
  'zh-tw': ['你好', '今天天氣很好，鳥兒在花園裡唱歌。'],
  lzh: ['安', '今日天氣甚佳，鳥於庭中鳴。'],
  yue: ['你好', '今日天氣好好，雀仔喺花園度唱歌。'],
  hr: ['bok', 'Danas je lijepo vrijeme i ptice pjevaju u vrtu.'],
  cs: ['ahoj', 'Dnes je krásné počasí a ptáci zpívají na zahradě.'],
  da: ['hej', 'Vejret er godt i dag, og fuglene synger i haven.'],
  nl: ['hallo', 'Het is vandaag mooi weer en de vogels zingen in de tuin.'],
  en: ['hello', 'The weather is lovely today, and birds are singing in the garden.'],
  et: ['tere', 'Täna on ilus ilm ja linnud laulavad aias.'],
  fa: ['سلام', 'امروز هوا زیباست و پرندگان در باغ آواز می‌خوانند.'],
  fil: ['mabuhay', 'Maligayang pagdating sa aming tahanan; maghahanda kami ng hapunan mamaya.'],
  fi: ['hei', 'Tänään on kaunis sää ja linnut laulavat puutarhassa.'],
  fr: ['bonjour', 'Il fait beau aujourd’hui et les oiseaux chantent dans le jardin.'],
  gd: ['halò', 'Tha an t-sìde brèagha an-diugh agus tha na h-eòin a’ seinn.'],
  ka: ['გამარჯობა', 'დღეს კარგი ამინდია და ჩიტები ბაღში მღერიან.'],
  de: ['hallo', 'Heute ist das Wetter schön und die Vögel singen im Garten.'],
  el: ['γεια', 'Σήμερα έχει ωραίο καιρό και τα πουλιά τραγουδούν στον κήπο.'],
  he: ['שלום', 'מזג האוויר יפה היום והציפורים שרות בגינה.'],
  hi: ['नमस्ते', 'आज मौसम सुहावना है और बगीचे में पक्षी गा रहे हैं।'],
  hu: ['szia', 'Ma szép az idő, és a madarak énekelnek a kertben.'],
  id: ['halo', 'Cuacanya cerah hari ini dan burung-burung bernyanyi di taman.'],
  it: ['ciao', 'Oggi il tempo è bello e gli uccelli cantano in giardino.'],
  ja: ['こんにちは', '今日は天気がよく、庭では鳥たちが歌っています。'],
  kn: ['ನಮಸ್ಕಾರ', 'ಇಂದು ಹವಾಮಾನ ಸುಂದರವಾಗಿದೆ ಮತ್ತು ಪಕ್ಷಿಗಳು ಹಾಡುತ್ತಿವೆ.'],
  kk: ['сәлем', 'Бүгін ауа райы жақсы, құстар бақта ән салып жүр.'],
  km: ['សួស្តី', 'ថ្ងៃនេះអាកាសធាតុល្អ ហើយសត្វបក្សីកំពុងច្រៀង។'],
  ko: ['안녕하세요', '오늘은 날씨가 좋고 정원에서 새들이 노래합니다.'],
  // Kurmancî samples: https://www.thekurdishacademy.com/blogs/learn-kurdish/kurdish-present-tense
  ku: ['Kurdî', 'Silav, tu çawa yî?'],
  lo: ['ສະບາຍດີ', 'ມື້ນີ້ອາກາດດີ ແລະ ນົກຮ້ອງເພງໃນສວນ.'],
  lv: ['sveiki', 'Šodien ir jauks laiks, un dārzā dzied putni.'],
  lt: ['labas', 'Šiandien gražus oras, o sode gieda paukščiai.'],
  ms: ['helo', 'Cuaca hari ini cerah dan burung-burung menyanyi di taman.'],
  ml: ['നമസ്കാരം', 'ഇന്ന് നല്ല കാലാവസ്ഥയാണ്, പക്ഷികൾ പൂന്തോട്ടത്തിൽ പാടുന്നു.'],
  mr: ['नमस्कार', 'आज हवामान छान आहे आणि बागेत पक्षी गात आहेत.'],
  ne: ['नमस्ते', 'आज मौसम राम्रो छ र बगैँचामा चराहरू गाउँदैछन्।'],
  no: ['hei', 'Været er fint i dag, og fuglene synger i hagen.'],
  or: ['ନମସ୍କାର', 'ଆଜି ପାଗ ଭଲ ଅଛି ଏବଂ ପକ୍ଷୀମାନେ ଗାଉଛନ୍ତି।'],
  ps: ['سلام', 'نن هوا ښه ده او مرغان په باغ کې سندرې وايي.'],
  pl: ['cześć', 'Dzisiaj jest piękna pogoda, a ptaki śpiewają w ogrodzie.'],
  pt: ['olá', 'Hoje o tempo está bonito e os pássaros cantam no jardim.'],
  pa: ['ਸਤ ਸ੍ਰੀ ਅਕਾਲ', 'ਅੱਜ ਮੌਸਮ ਸੋਹਣਾ ਹੈ ਅਤੇ ਬਾਗ਼ ਵਿੱਚ ਪੰਛੀ ਗਾ ਰਹੇ ਹਨ।'],
  ro: ['salut', 'Astăzi este o zi frumoasă, iar păsările cântă în grădină.'],
  ru: ['привет', 'Сегодня хорошая погода, и птицы поют в саду.'],
  sr: ['здраво', 'Данас је лепо време и птице певају у башти.'],
  si: ['ආයුබෝවන්', 'අද කාලගුණය ලස්සනයි, වත්තේ කුරුල්ලෝ ගී ගයති.'],
  sk: ['ahoj', 'Dnes je krásne počasie a vtáky spievajú v záhrade.'],
  sl: ['živjo', 'Danes je lepo vreme in ptice pojejo na vrtu.'],
  es: ['hola', 'Hoy hace buen tiempo y los pájaros cantan en el jardín.'],
  sw: ['jambo', 'Hali ya hewa ni nzuri leo na ndege wanaimba bustanini.'],
  sv: ['hej', 'Vädret är fint i dag och fåglarna sjunger i trädgården.'],
  tl: ['kumusta', 'Pagkatapos ng klase, dumaan kami sa palengke upang bumili ng sariwang prutas.'],
  ta: ['வணக்கம்', 'இன்று வானிலை நன்றாக உள்ளது, தோட்டத்தில் பறவைகள் பாடுகின்றன.'],
  te: ['నమస్కారం', 'ఈ రోజు వాతావరణం బాగుంది, తోటలో పక్షులు పాడుతున్నాయి.'],
  th: ['สวัสดี', 'วันนี้อากาศดีและนกร้องเพลงอยู่ในสวน'],
  tr: ['merhaba', 'Bugün hava güzel ve kuşlar bahçede şarkı söylüyor.'],
  uk: ['привіт', 'Сьогодні гарна погода, і птахи співають у саду.'],
  ur: ['سلام', 'آج موسم خوشگوار ہے اور پرندے باغ میں گاتے ہیں۔'],
  uz: ['salom', 'Bugun havo yaxshi va bog‘da qushlar sayrayapti.'],
  vi: ['xin chào', 'Hôm nay thời tiết đẹp và chim hót trong khu vườn.'],
};

// Independently authored reading/travel paragraphs (one per detector-map code).
const paragraphs = {
  ace: 'Bak uroe, awak geutanyoe meurumpok di rumoh baca. Teuma geutanyoe mumbaca haba baro ngon nyan jak u pasai.',
  af: 'Mila besoek Saterdag die plaaslike biblioteek om ’n boek oor voëls te leen. Daarna stap sy huis toe en vertel haar broer van die pragtige illustrasies.',
  sq: 'Arta shkoi në bibliotekë për të gjetur një libër me përralla. Ajo u ul pranë dritares dhe lexoi derisa dielli perëndoi.',
  am: 'ሳራ በእረፍት ቀን ወደ ገበያ ሄደች። ትኩስ ፍራፍሬ ገዛች እና ለቤተሰቧ ምሳ አዘጋጀች።',
  ar: 'ذهبت ليلى إلى المكتبة بعد الظهر لتستعير كتابًا جديدًا. جلست قرب النافذة وقرأت حتى غابت الشمس.',
  hy: 'Անին շաբաթ օրը այցելեց քաղաքի գրադարանը և այնտեղ նոր պատմվածքների գիրք գտավ։ Երեկոյան նա այն կարդաց իր եղբոր հետ։',
  az: 'Aysel şənbə günü şəhər kitabxanasına getdi və yeni bir hekayə kitabı tapdı. Axşam onu qardaşı ilə birlikdə oxudu.',
  be: 'У суботу Ганна пайшла ў гарадскую бібліятэку і знайшла новую кнігу апавяданняў. Увечары яна чытала яе разам з братам.',
  bn: 'রিনা শনিবার শহরের গ্রন্থাগারে গিয়ে একটি নতুন গল্পের বই ধার নিল। সন্ধ্যায় সে ভাইয়ের সঙ্গে বইটি পড়ল।',
  bg: 'В събота Елена отиде в градската библиотека и взе нова книга с разкази. Вечерта я прочете заедно с брат си.',
  my: 'မေသည် စနေနေ့တွင် မြို့စာကြည့်တိုက်သို့ သွားပြီး ပုံပြင်စာအုပ်အသစ်တစ်အုပ် ငှားခဲ့သည်။ ညနေတွင် သူမက အစ်ကိုနှင့်အတူ ဖတ်ခဲ့သည်။',
  ca: 'La Júlia va anar dissabte a la biblioteca del barri per buscar un llibre d’aventures. Al vespre en va llegir un capítol amb el seu germà.',
  ceb: 'Miadto si Liza sa librarya sa lungsod niadtong Sabado aron manghulam og bag-ong libro. Gibasa niya kini uban sa iyang igsoon pagkagabii.',
  'zh-cn': '周六，林娜去了社区图书馆，借了一本新的旅行故事书。晚上，她和弟弟一起读了其中一章。',
  'zh-tw': '週六，林娜去了社區圖書館，借了一本新的旅行故事書。晚上，她和弟弟一起讀了其中一章。',
  lzh: '週六，林娜入里中書院，借遊記一冊。夜與弟共讀其一章。',
  yue: '星期六阿玲去咗附近間圖書館，借咗一本旅行故事書。夜晚佢同細佬一齊睇咗一章。',
  hr: 'Maja je u subotu posjetila gradsku knjižnicu i posudila novu knjigu priča. Navečer ju je čitala sa svojim bratom.',
  cs: 'Anna v sobotu navštívila městskou knihovnu a půjčila si novou knihu příběhů. Večer si ji četla se svým bratrem.',
  da: 'Anna besøgte byens bibliotek lørdag og lånte en ny bog med fortællinger. Om aftenen læste hun den sammen med sin bror.',
  nl: 'Mila bezocht zaterdag de bibliotheek in de buurt en leende een nieuw verhalenboek. ’s Avonds las ze een hoofdstuk samen met haar broer.',
  en: 'Maya visited the neighborhood library on Saturday and borrowed a new book of travel stories. In the evening, she read one chapter with her brother.',
  et: 'Mari külastas laupäeval linnaraamatukogu ja laenutas uue jutukogu. Õhtul luges ta ühe loo koos vennaga läbi.',
  fa: 'سارا روز شنبه به کتابخانه محله رفت و یک کتاب داستان تازه امانت گرفت. شب، یک فصل از آن را همراه برادرش خواند.',
  fil: 'Noong Sabado, pumunta si Liza sa aklatan ng barangay at humiram ng bagong nobela. Kinagabihan, binasa niya ito kasama ang kanyang kapatid.',
  fi: 'Aino kävi lauantaina kaupunginkirjastossa ja lainasi uuden novellikokoelman. Illalla hän luki yhden tarinan veljensä kanssa.',
  fr: 'Samedi, Léa est allée à la bibliothèque du quartier pour emprunter un nouveau recueil de récits. Le soir, elle en a lu un chapitre avec son frère.',
  gd: 'Chaidh Màiri gu leabharlann a’ bhaile Disathairne agus fhuair i leabhar ùr de sgeulachdan. Leugh i caibideil còmhla ri a bràthair air an fheasgar.',
  ka: 'ნინო შაბათს ქალაქის ბიბლიოთეკაში წავიდა და ახალი მოთხრობების წიგნი ისესხა. საღამოს ერთი თავი ძმასთან ერთად წაიკითხა.',
  de: 'Mila besuchte am Samstag die Stadtbibliothek und lieh sich einen neuen Erzählband aus. Am Abend las sie ein Kapitel zusammen mit ihrem Bruder.',
  el: 'Η Μαρία πήγε το Σάββατο στη βιβλιοθήκη της γειτονιάς και δανείστηκε ένα νέο βιβλίο ιστοριών. Το βράδυ διάβασε ένα κεφάλαιο με τον αδελφό της.',
  he: 'נועה ביקרה בשבת בספרייה השכונתית ושאלה ספר סיפורים חדש. בערב היא קראה פרק אחד יחד עם אחיה.',
  hi: 'रीमा शनिवार को मोहल्ले की पुस्तकालय गई और कहानियों की एक नई किताब लाई। शाम को उसने अपने भाई के साथ एक अध्याय पढ़ा।',
  hu: 'Mila szombaton elment a városi könyvtárba, és kikölcsönzött egy új mesekönyvet. Este az egyik fejezetet a bátyjával olvasta el.',
  id: 'Pada hari Sabtu, Rina pergi ke perpustakaan kota dan meminjam buku cerita yang baru. Malamnya, ia membaca satu bab bersama adiknya.',
  it: 'Sabato, Giulia è andata alla biblioteca del quartiere e ha preso in prestito un nuovo libro di racconti. La sera ne ha letto un capitolo con suo fratello.',
  ja: '土曜日、優子は近所の図書館へ行き、新しい旅行記を借りました。夜には弟と一緒に一章を読みました。',
  kn: 'ಶನಿವಾರ ಮೀರಾ ನಗರದ ಗ್ರಂಥಾಲಯಕ್ಕೆ ಹೋಗಿ ಹೊಸ ಕಥೆಗಳ ಪುಸ್ತಕವನ್ನು ಪಡೆದಳು. ಸಂಜೆ ಅವಳು ತನ್ನ ಸಹೋದರನೊಂದಿಗೆ ಒಂದು ಅಧ್ಯಾಯವನ್ನು ಓದಿದಳು.',
  kk: 'Сенбі күні Айдана қалалық кітапханаға барып, жаңа әңгімелер жинағын алды. Кешке ол бір тарауды інісімен бірге оқыды.',
  km: 'នៅថ្ងៃសៅរ៍ សុខា បានទៅបណ្ណាល័យក្នុងសង្កាត់ ហើយខ្ចីសៀវភៅរឿងថ្មីមួយក្បាល។ ពេលល្ងាច នាងអានមួយជំពូកជាមួយប្អូនប្រុស។',
  // Kurmancî sample text: https://www.omniglot.com/writing/kurdish.htm
  ku: 'Hemû mirov azad û di weqar û mafan de wekhev tên dinyayê. Ew xwedî hiş û şuûr in û divê li hember hev bi zihniyeteke bratiyê bilivin.',
  ko: '토요일에 민지는 동네 도서관에 가서 새 이야기책을 빌렸습니다. 저녁에는 동생과 함께 한 장을 읽었습니다.',
  lo: 'ວັນເສົາ ມາລີໄປຫໍສະໝຸດໃນເມືອງ ແລະ ຢືມປຶ້ມນິທານເຫຼັ້ມໃໝ່. ຕອນແລງ ນາງອ່ານບົດໜຶ່ງກັບນ້ອງຊາຍ.',
  lv: 'Sestdien Elīna apmeklēja pilsētas bibliotēku un aizņēmās jaunu stāstu grāmatu. Vakarā viņa vienu nodaļu izlasīja kopā ar brāli.',
  lt: 'Šeštadienį Milda apsilankė miesto bibliotekoje ir pasiskolino naują pasakojimų knygą. Vakare vieną skyrių ji perskaitė su broliu.',
  ms: 'Pada hari Sabtu, Aina pergi ke perpustakaan bandar dan meminjam sebuah buku cerita baharu. Pada waktu malam, dia membaca satu bab bersama adiknya.',
  ml: 'ശനിയാഴ്ച മീര നഗരത്തിലെ വായനശാലയിൽ പോയി പുതിയ കഥാപുസ്തകം എടുത്തു. വൈകുന്നേരം അവൾ സഹോദരനൊപ്പം ഒരു അധ്യായം വായിച്ചു.',
  mr: 'शनिवारी मीरा शहरातील वाचनालयात गेली आणि गोष्टींचे नवे पुस्तक आणले. संध्याकाळी तिने भावासोबत एक प्रकरण वाचले.',
  ne: 'शनिबार रीमा नगरको पुस्तकालयमा गइन् र नयाँ कथाको किताब लिइन्। बेलुका उनले भाइसँग एउटा अध्याय पढिन्।',
  no: 'Maja dro til biblioteket i byen på lørdag og lånte en ny bok med fortellinger. Om kvelden leste hun et kapittel sammen med broren.',
  or: 'ଶନିବାର ମୀରା ସହର ପାଠାଗାରକୁ ଯାଇ ନୂଆ କାହାଣୀ ବହିଟିଏ ଆଣିଲା। ସନ୍ଧ୍ୟାରେ ସେ ଭାଇ ସହିତ ଗୋଟିଏ ଅଧ୍ୟାୟ ପଢ଼ିଲା।',
  ps: 'مریم د شنبې په ورځ د ښار کتابتون ته ولاړه او د کیسو نوی کتاب یې پور واخیست. ماښام یې یو فصل له خپل ورور سره ولوست.',
  pl: 'W sobotę Maja odwiedziła bibliotekę miejską i wypożyczyła nowy zbiór opowiadań. Wieczorem przeczytała jeden rozdział razem z bratem.',
  pt: 'No sábado, a Ana foi à biblioteca do bairro e pegou emprestado um novo livro de histórias. À noite, leu um capítulo com o irmão.',
  pa: 'ਸ਼ਨੀਵਾਰ ਨੂੰ ਮੀਰਾ ਸ਼ਹਿਰ ਦੀ ਲਾਇਬ੍ਰੇਰੀ ਗਈ ਅਤੇ ਕਹਾਣੀਆਂ ਦੀ ਨਵੀਂ ਕਿਤਾਬ ਲੈ ਆਈ। ਸ਼ਾਮ ਨੂੰ ਉਸ ਨੇ ਆਪਣੇ ਭਰਾ ਨਾਲ ਇੱਕ ਅਧਿਆਇ ਪੜ੍ਹਿਆ।',
  ro: 'Sâmbătă, Mara a mers la biblioteca din cartier și a împrumutat o carte nouă de povești. Seara a citit un capitol împreună cu fratele ei.',
  ru: 'В субботу Мария пошла в городскую библиотеку и взяла новую книгу рассказов. Вечером она прочитала одну главу вместе с братом.',
  sr: 'Милица је у суботу отишла у градску библиотеку и позајмила нову књигу прича. Увече је једно поглавље прочитала са братом.',
  si: 'සෙනසුරාදා නිමා නගර පුස්තකාලයට ගොස් අලුත් කතා පොතක් ණයට ගත්තාය. සවස ඇය තම සහෝදරයා සමඟ එහි එක් පරිච්ඡේදයක් කියවීය.',
  sk: 'Mária v sobotu navštívila mestskú knižnicu a požičala si novú knihu príbehov. Večer si prečítala jednu kapitolu so svojím bratom.',
  sl: 'Maja je v soboto obiskala mestno knjižnico in si izposodila novo knjigo zgodb. Zvečer je eno poglavje prebrala skupaj z bratom.',
  es: 'El sábado, Lucía fue a la biblioteca del barrio y pidió prestado un libro nuevo de relatos. Por la noche leyó un capítulo con su hermano.',
  sw: 'Jumamosi, Amina alienda kwenye maktaba ya mtaa na kuazima kitabu kipya cha hadithi. Jioni alisoma sura moja pamoja na kaka yake.',
  sv: 'Maja besökte stadsbiblioteket på lördagen och lånade en ny bok med berättelser. På kvällen läste hon ett kapitel tillsammans med sin bror.',
  tl: 'Noong Sabado, dumaan si Ana sa tindahan ng gulay pagkatapos ng trabaho. Pinili niya ang mga sariwang mangga para sa almusal ng pamilya.',
  ta: 'சனிக்கிழமை மீனா நகர நூலகத்திற்குச் சென்று புதிய சிறுகதை நூலைக் கடனாகப் பெற்றாள். மாலையில் அவள் தம்பியுடன் ஒரு பகுதியைப் படித்தாள்.',
  te: 'శనివారం మీనా పట్టణ గ్రంథాలయానికి వెళ్లి కొత్త కథల పుస్తకాన్ని తీసుకుంది. సాయంత్రం ఆమె తన తమ్ముడితో ఒక అధ్యాయం చదివింది.',
  th: 'วันเสาร์ มาลีไปห้องสมุดในย่านของเธอและยืมหนังสือนิทานเล่มใหม่ ตอนเย็นเธออ่านหนึ่งบทกับน้องชาย',
  tr: 'Cumartesi günü Elif mahalle kütüphanesine gidip yeni bir öykü kitabı ödünç aldı. Akşam kardeşiyle birlikte bir bölüm okudu.',
  uk: 'У суботу Олена відвідала міську бібліотеку й позичила нову збірку оповідань. Увечері вона прочитала розділ разом із братом.',
  ur: 'مریم ہفتے کے روز محلے کی لائبریری گئی اور کہانیوں کی ایک نئی کتاب مستعار لی۔ شام کو اس نے بھائی کے ساتھ ایک باب پڑھا۔',
  uz: 'Shanba kuni Malika shahar kutubxonasiga borib, yangi hikoyalar kitobini oldi. Kechqurun u bir bobni ukasi bilan birga o‘qidi.',
  vi: 'Hôm thứ Bảy, Mai đến thư viện khu phố và mượn một cuốn truyện mới. Buổi tối, cô đọc một chương cùng em trai.',
};

const ambiguousWords = new Map();
for (const language of Object.keys(phrases)) {
  const word = phrases[language][0];
  const candidates = ambiguousWords.get(word) ?? [];
  candidates.push(language);
  ambiguousWords.set(word, candidates);
}
for (const [word, candidates] of ambiguousWords) {
  if (candidates.length > 1) ambiguousWords.set(word, candidates);
  else ambiguousWords.delete(word);
}
// Shared greeting senses: https://en.wiktionary.org/wiki/salut and https://en.wiktionary.org/wiki/sveiki
for (const [word, candidates] of Object.entries({
  salut: ['ca', 'fr', 'ro'],
  sveiki: ['lv', 'lt'],
})) ambiguousWords.set(word, candidates);

export const supportedLanguages = [...new Set(Object.values(LANGUAGE_NAME_TO_CODE_MAP).map(getCanonicalCode))].sort();
// Sorani greetings: https://www.thekurdishacademy.com/blogs/learn-kurdish/how-to-learn-sorani-kurdish
// Arabic-script sample text: https://www.omniglot.com/writing/kurdish.htm
export const scriptSamples = [
  { id: 'ku-arabic-word', expected: 'ku', category: 'word', text: 'سڵاو' },
  { id: 'ku-arabic-sentence', expected: 'ku', category: 'sentence', text: 'سڵاو هاوڕێم! چۆنی؟' },
  {
    id: 'ku-arabic-paragraph',
    expected: 'ku',
    category: 'paragraph',
    text: 'هەموو مرۆڤ ئازاد و دوەقار و مافان دە وەکهەڤ تێن دنیایێ. ئەو خوەدی هش و شوئوورن و دڤێ لهەمبەر هەڤ بزهنیەتەکە براتیێ بلڤن.',
  },
];
export const samples = supportedLanguages.flatMap(language => {
  const pair = phrases[language];
  if (!pair) return [];
  const wordCandidates = ambiguousWords.get(pair[0]);
  const independentParagraph = paragraphs[language];
  const acceptableLanguages = ['tl', 'fil'].includes(language) ? ['tl', 'fil'] : [language];
  const finalMark = ['zh-cn', 'zh-tw', 'lzh', 'yue', 'ja', 'km'].includes(language) ? '。' : '.';
  const firstParagraphSentence = independentParagraph.split(/[.!?。！？]/u)[0];
  const longSentence = `${pair[1].replace(/[.!?。！？]+$/u, '')} — ${firstParagraphSentence.replace(/[.!?。！？]+$/u, '')}${finalMark}`;
  const rows = [
    { id: `${language}-word`, expected: wordCandidates ? null : language, acceptableLanguages, candidates: wordCandidates ?? undefined, category: wordCandidates ? 'ambiguous-word' : 'word', text: pair[0] },
    { id: `${language}-sentence`, expected: language, acceptableLanguages, category: 'sentence', text: pair[1] },
    { id: `${language}-long`, expected: language, acceptableLanguages, category: 'long-sentence', text: longSentence },
    { id: `${language}-paragraph`, expected: language, acceptableLanguages, category: 'paragraph', text: independentParagraph },
  ];
  const upper = pair[1].toUpperCase();
  const lower = pair[1].toLowerCase();
  if (upper !== pair[1]) rows.push({ id: `${language}-uppercase`, expected: language, acceptableLanguages, category: 'uppercase', text: upper });
  if (lower !== pair[1]) rows.push({ id: `${language}-lowercase`, expected: language, acceptableLanguages, category: 'lowercase', text: lower });
  return rows;
});
export const datasetGaps = supportedLanguages.filter(language => !phrases[language]);
export const specialSamples = [
  { id: 'mixed-en-fr', expected: null, category: 'mixed-language', text: 'The weather is lovely aujourd’hui, and birds chant dans le jardin.' },
  { id: 'mixed-es-en', expected: null, category: 'mixed-language', text: 'Hoy hace buen tiempo, and the birds are singing in the garden.' },
  { id: 'ambiguous-ja-kanji', expected: null, category: 'ambiguous', text: '東京' },
  { id: 'ambiguous-short', expected: null, category: 'ambiguous', text: 'no' },
  { id: 'regression-turkish-bugun', expected: 'tr', category: 'regression', text: 'Bugün' },
  { id: 'regression-kurdish-kurdi', expected: 'ku', category: 'regression', text: 'کوردی' },
  { id: 'nonlinguistic-number', expected: null, category: 'non-linguistic', text: '12345 67890' },
  { id: 'nonlinguistic-symbols', expected: null, category: 'non-linguistic', text: '— … !!! ###' },
  { id: 'empty', expected: null, category: 'non-linguistic', text: '' },
];
// Selected from the Bilingual audits as detector inputs only; their direction results are not labels here.
export const regressionSamples = [
  {
    id: 'regression-fa-inline-technical-terms',
    expected: 'fa',
    category: 'regression',
    experimentalProvenance: 'phase-4 technical-term sample',
    text: 'برای تبدیل تصویر به متن می\u200cتوانید از سرویس Microsoft و API آن استفاده کنید. تصویر را بارگذاری کنید تا متن استخراج\u200cشده نمایش داده شود.',
  },
  {
    id: 'regression-ja-inline-technical-terms',
    expected: 'ja',
    category: 'regression',
    experimentalProvenance: 'phase-4 technical-term sample',
    text: '画像からテキストを抽出するには、Microsoft の OCR API を使用してください。設定画面から認識言語を変更できます。',
  },
  {
    id: 'regression-ru-inline-technical-term',
    expected: 'ru',
    category: 'regression',
    experimentalProvenance: 'phase-4 technical-term sample',
    text: 'После обновления пакетов запустите Docker и убедитесь, что приложение снова принимает входящие запросы от пользователей.',
  },
  {
    id: 'regression-en-cyrillic-name',
    expected: 'en',
    category: 'regression',
    experimentalProvenance: 'phase-4 mixed-script control',
    text: 'In the second chapter, Наташа walks along the river and decides to return to the village before sunset.',
  },
  {
    id: 'regression-sr-dual-script',
    expected: 'sr',
    category: 'regression',
    experimentalProvenance: 'phase-4 dual-script control',
    text: 'Данас смо посетили градску библиотеку и разговарали о новим књигама. Sutra ćemo se ponovo sastati i nastaviti razgovor.',
  },
  {
    id: 'regression-ru-embedded-english',
    expected: null,
    category: 'mixed-language',
    experimentalProvenance: 'phase-3 code-switch holdout; excluded from accuracy',
    text: 'Перед тем как закрыть окно обязательно wait пока система завершит проверку и сохранит новые настройки.',
  },
  {
    id: 'regression-en-embedded-han',
    expected: null,
    category: 'mixed-language',
    experimentalProvenance: 'phase-3 code-switch holdout; excluded from accuracy',
    text: 'The on-screen message reads 不要关闭电脑 while the system installs the update and saves your files.',
  },
];
export const baseDataset = [...samples, ...specialSamples];
export const dataset = [...baseDataset, ...scriptSamples, ...regressionSamples];
