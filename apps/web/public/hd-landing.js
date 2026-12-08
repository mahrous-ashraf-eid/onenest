// وان نيست، صفحة الهبوط: تبديل اللغة (عربي/إنجليزي) والوضع (فاتح/داكن).
// النصوص أصلية مكتوبة للمشروع؛ لا محتوى منسوخًا من أي مرجع. التفضيل يُحفظ محليًا.
const I18N = {
  ar: {
    docTitle: 'OneNest | وان نيست', trialTabsAria: 'أقسام التجربة', trialInputAria: 'رسالتك للمحاكاة',
    brandSlogan:'كل أعمالك بتكبر في مكان واحد',
    brand: '<img class="oneNestSymbol green" src="/brand-onenest/symbol-green.png" alt=""><img class="oneNestSymbol ivory" src="/brand-onenest/symbol-ivory.png" alt=""><span class="oneNestWord" dir="ltr">OneNest</span>',
    trialNotice: 'محاكاة محلية بقواعد ثابتة على متجر تجريبي، ليست ذكاءً اصطناعيًا حيًا. لا حساب ولا بيانات شخصية ولا رصيد ولا طلب حقيقي.',
    trialPrivacy: "ردود بقواعد ثابتة على كتالوج تجريبي. المحادثة لا تُحفظ أو تُرسل للخادم، ولا تدخل بيانات شخصية حقيقية. تجربة الأوردر هنا لا تنشئ طلبًا؛ في المنتج الفعلي يلزم جمع بيانات صحيحة وموافقة مرتبطة بالملخص ثم اجتياز بوابات الطلب والدفع المستقلة. تُحفظ تفضيلات اللغة والمظهر محليًا. التسجيل خطوة منفصلة.",
    trialTabChat: 'المحادثة', trialTabProducts: 'المنتجات', trialTabOrders: 'الأوردرات التجريبية',
    trialPh: 'اكتب سؤالك عن المتجر التجريبي...', trialSend: 'ابعت',
    trialProductsNote: 'كتالوج تجريبي بأسعار ثابتة كأمثلة، وليس متجرًا حقيقيًا.',
    trialOrdersNote: 'الأوردرات التجريبية تعيش في هذه الجلسة فقط ولا تُحفظ ولا تُرسل.',
    trialOrdersEmpty: 'لا أوردرات تجريبية بعد. جرّب تطلب من تابة المحادثة.',
    trialAsk: 'اسأل عنه', trialUnavailable: 'مش متاح دلوقتي', trialOrderCta: 'اطلبه',
    navFeatures: 'المميزات', navHow: 'إزاي بيشتغل', navDemo: 'عرض حي', navFaq: 'أسئلة شائعة', navLogin: 'تسجيل الدخول', navLoginSm: 'دخول', navCta: 'ابدأ التجربة',
    heroPill: 'مصمم للتاجر العربي — عربي أولاً',
    heroTitle: 'وان نيست: مساعد بيع <em>عربي</em> بيرد على عملاءك ويقفل البيع',
    heroSub: 'بيفهم لهجة عميلك، بيعرض منتجاتك أو خدماتك بالأسعار اللي إنت حطها، وبيأكد معاك كل أوردر أو حجز قبل اعتماده. التحكم كله في إيدك، والمساعد شغال بحدودك.',
    heroFine: 'النسخة الحالية نموذج تجريبي محلي — ردود التجربة محاكاة توضيحية، مش ذكاء اصطناعي حي متصل.',
    ctaTrial: 'جرّب المحادثة التجريبية', ctaStart: 'سجّل متجرك',
    demoShop: 'متجر الهدايا · ماسنجر', demoTag: 'المساعد بيرد (محاكاة)',
    demoB1: 'السلام عليكم، الهودي ده بكام؟',
    demoB2: 'وعليكم السلام 😊 الهودي الشتوي بـ 450 جنيه، وكل المقاسات متاحة. تحب أطلبهولك؟',
    demoB3: 'أيوه، مقاس L والشحن للقاهرة',
    demoB4: 'تمام! الإجمالي 510 جنيه شامل الشحن. أكد الأوردر؟',
    demoOrder: 'أوردر جديد #103', demoOrderSub: 'هودي شتوي L · القاهرة · 510 ج · بانتظار تأكيد التاجر',
    demoNote: 'مثال توضيحي — مش محادثة عميل حقيقي',
    t1t: 'أنت صاحب القرار', t1p: 'كل أوردر بيعدي على موافقتك، والردود الآلية ليها حدود إنت اللي بتحددها وتقدر توقفها في أي وقت.',
    t2t: 'حقائق متجرك محفوظة', t2p: 'الأسعار والمنتجات والمواعيد اللي بتسجلها هي اللي المساعد بيلتزم بيها، ومحدش يقدر يغيرها غيرك.',
    t3t: 'فريقك وصلاحياته', t3p: 'كل عضو في فريقك بيشوف ويتحكم بس في الأقسام اللي بتسمحهاله، وبيانات براندك معزولة عن غيرك.',
    trialTitle: 'جرّب رحلة البيع بنفسك', trialRegister: 'سجّل متجرك وابدأ التهيئة',
    featTitle: 'كل اللي محتاجه عشان تبيع من مكان واحد',
    featSub: 'قدرات النسخة التجريبية الحالية من وان نيست — جرّبها ببيانات تجريبية، والأجزاء اللي لسه بتتفعّل موسومة بوضوح.',
    f1t: 'مساعد مبيعات عربي', f1tag: 'محاكاة', f1p: 'بيرد على استفسارات عملاءك بلهجتهم، ويقترح ردود مناسبة تقدر تراجعها وتعدلها قبل الإرسال.',
    f2t: 'صندوق رسايل موحّد', f2p: 'كل محادثات عملاءك في مكان واحد، مع ملخص الأوردر والموافقة من نفس الشاشة.',
    f3t: 'أوردرات COD كاملة', f3p: 'من الملخص لموافقة العميل لتأكيد التاجر لمراجعة الدفع اليدوي — كل خطوة موثقة ومراجعة.',
    f4t: 'منتجات ومخزون وتنبيهات', f4p: 'سجّل منتجاتك وأسعارك وحدود المخزون، والتنبيه يوصلك جوه اللوحة أول ما حاجة تقل.',
    f5t: 'سجل عملاء من أوردراتك', f5p: 'تجميع تلقائي لعملائك من الأوردرات المسجلة: عدد الطلبات، الإجمالي المسجل، والمدفوع الموثّق.',
    f6t: 'جدولة محتوى ونشر مفوّض', f6tag: 'محاكاة', f6p: 'خطط بوستاتك بقوالب جاهزة وراجعها قبل النشر — النشر الفعلي بيشتغل بس بتفويضك وبعد ربط القنوات.',
    f7t: 'نظرة عامة وتقارير', f7p: 'المبيعات والأوردرات والمحادثات ومحتاجينك دلوقتي — كلها في صفحة واحدة أول ما تفتح.',
    f8t: 'فريقك وصلاحياته', f8p: 'أضف أعضاء فريقك بصلاحيات أقسام دقيقة، والمالك بس هو اللي يقدر يعلّم الدفع ويدير الأعضاء.',
    howTitle: 'اشغّله في ٣ خطوات', howSub: 'ابدأ بالتجربة المعزولة من غير تسجيل، وبعدها سجّل متجرك ببيانات تجريبية لحد ما تتأكد إن الرحلة مناسبة ليك.',
    s1t: 'سجّل متجرك', s1p: 'حساب تجريبي في دقيقة، من غير بطاقة ولا التزام.',
    s2t: 'أضف منتجاتك وأسعارك', s2p: 'المساعد بيلتزم باللي بتسجله بالظبط — سعرك ومواعيدك وطريقتك.',
    s3t: 'جرّب المساعد بنفسك', s3p: 'اتكلم معاه كأنك عميل قبل ما يشتغل مع عملاءك، وراجع كل رد.',
    faqTitle: 'أسئلة شائعة',
    q1: 'هل المساعد ذكاء اصطناعي حقيقي؟', a1: 'النسخة التجريبية الحالية بتستخدم ردود محاكاة ثابتة عشان تجرب الرحلة كاملة. الوكيل الحقيقي المتصل بمزود AI بيتحقق ويتختبر قبل أي تشغيل فعلي، ومش هنسميه ذكاء اصطناعي قبل ما يثبت قدامك.',
    q2: 'هل أحتاج أربط فيسبوك أو إنستجرام؟', a2: 'لسه. الربط المباشر بصفحات التواصل قيد الإعداد، والتجربة الحالية محلية بالكامل من غير أي قناة خارجية.',
    q3: 'هل بياناتي وبيانات عملائي في أمان؟', a3: 'كل براند معزول تمامًا عن غيره على مستوى قاعدة البيانات، وفريقك بصلاحيات أقسام إنت بتمنحها. مفيش مشاركة لبياناتك مع أي براند تاني.',
    q4: 'هل فيه التزام أو اشتراك؟', a4: 'التجربة مجانية برصيد نقاط تجريبي، من غير بطاقة. الأسعار التجارية هتتعلن بوضوح قبل أي تشغيل مدفوع.',
    finalTitle: 'جاهز تشوف متجرك <em>بمساعد بيع؟</em>', finalSub: 'جرّب المحادثة التجريبية دلوقتي، أو سجّل متجرك وابدأ التهيئة على بيانات تجريبية.', finalCta: 'ابدأ التجربة المجانية',
    navPricing: 'الأسعار',
    priceTitle: 'باقات نقاط واضحة، من غير مفاجآت',
    priceSub: 'ابدأ بباقة مجانية، وكبّر على قد شغلك — والنقطة بجنيه واحد. الاشتراك المدفوع هيتفعّل مع الإطلاق التجاري.',
    pkgFreeTag: 'تجربة مجانية', pkgBundle: 'باقة', pkgPopular: 'الأكثر طلبًا', pkgUnit: 'نقطة', pkgEGP: 'ج.م', pkgCta: 'ابدأ التجربة',
    pkgFree1: 'أول ما تفتح حسابك', pkgFree2: 'صالحة 90 يوم',
    pkgR1: '≈ 3,333 رد من المساعد', pkgR2: '≈ 6,666 رد من المساعد', pkgR3: '≈ 13,333 رد من المساعد', pkgR4: '≈ 33,333 رد من المساعد',
    useTitle: 'سعر كل استعمال', useUnit: 'النقطة بـ 1 ج.م.',
    u1: 'رد المساعد على رسالة', u2: 'تفريغ فويس نوت', u3: 'مرحلة في تصميم الإعلانات', u4: 'صورة إعلان',
    u5: 'تعليق صوتي', u6: 'خطوة في حملة ذكية', u7: 'بحث عن كريتفز أونلاين', u8: 'كتابة كابشن',
    pkgUnit2a: 'نقطة', pkgUnit2b: 'نقطة', pkgUnit2c: 'نقطة', pkgUnit2d: 'نقطة', pkgUnit2e: 'نقطة', pkgUnit2f: 'نقطة', pkgUnit2g: 'نقطة', pkgUnit2h: 'نقطة',
    useFree: '✓ مجانًا: رد على كومنت، إطلاق حملة، نشر بوست.',
    footBlurb: 'منصة عربية بتساعد أصحاب البراندات يحوّلوا رسايل عملائهم لأوردرات — بتحكم كامل ووضوح كامل.',
    footProduct: 'المنتج', footLegal: 'قانوني',
    footRights: 'وان نيست 2026 ©، كل الحقوق محفوظة', footTag: 'صُنع للتاجر العربي', footLegalNote: 'صفحات الخصوصية والشروط هتتوفر قبل الإطلاق التجاري. المنصة حاليًا نسخة تجريبية خاصة.',
  },
  en: {
    docTitle: 'OneNest', trialTabsAria: 'Demo sections', trialInputAria: 'Your message to the simulation',
    brandSlogan:'Your Business. All in One Place',
    brand: '<img class="oneNestSymbol green" src="/brand-onenest/symbol-green.png" alt=""><img class="oneNestSymbol ivory" src="/brand-onenest/symbol-ivory.png" alt=""><span class="oneNestWord" dir="ltr">OneNest</span>',
    trialNotice: 'A local simulation with fixed rules over a demo store, not live AI. No account, personal data, credits or real orders.',
    trialPrivacy: "Fixed-rule replies over a demo catalog. The conversation is not saved or sent to the server; do not enter real personal data. The order journey here creates no order; the real product needs valid customer details, consent tied to the summary and separate order/payment checks. Language and theme preferences are saved locally. Registration is a separate step.",
    trialTabChat: 'Chat', trialTabProducts: 'Products', trialTabOrders: 'Trial orders',
    trialPh: 'Type your question about the demo store...', trialSend: 'Send',
    trialProductsNote: 'A demo catalog with fixed example prices, not a real store.',
    trialOrdersNote: 'Trial orders live in this session only and are never saved or sent.',
    trialOrdersEmpty: 'No trial orders yet. Try ordering from the chat tab.',
    trialAsk: 'Ask about it', trialUnavailable: 'Unavailable now', trialOrderCta: 'Order it',
    navFeatures: 'Features', navHow: 'How it works', navDemo: 'Live demo', navFaq: 'FAQ', navLogin: 'Log in', navLoginSm: 'Log in', navCta: 'Start the trial',
    heroPill: 'Built for the Arab merchant - Arabic first',
    heroTitle: 'OneNest: an <em>Arabic</em> sales assistant that answers your customers and closes the sale',
    heroSub: "It understands your customer's dialect, shows your products or services at the prices you set, and confirms every order or booking with you before it counts. You stay in control; the assistant works within your limits.",
    heroFine: 'The current version is a local trial build - demo replies are an illustrative simulation, not a connected live AI.',
    ctaTrial: 'Try the demo chat', ctaStart: 'Register your store',
    demoShop: 'Gift Shop · Messenger', demoTag: 'Assistant replying (simulation)',
    demoB1: 'Hi, how much is this hoodie?',
    demoB2: 'Hello! The winter hoodie is EGP 450 and all sizes are available. Want me to order it for you?',
    demoB3: 'Yes, size L, shipping to Cairo',
    demoB4: 'Done! Total is EGP 510 including shipping. Confirm the order?',
    demoOrder: 'New order #103', demoOrderSub: 'Winter hoodie L · Cairo · EGP 510 · awaiting merchant confirmation',
    demoNote: 'Illustrative example - not a real customer conversation',
    t1t: 'You make the call', t1p: 'Every order passes your approval, and automated replies run within limits you set and can pause anytime.',
    t2t: 'Your store facts stay yours', t2p: 'The prices, products and hours you record are exactly what the assistant sticks to, and nobody else can change them.',
    t3t: 'Your team and permissions', t3p: "Each team member sees and controls only the sections you grant, and your brand's data is isolated from everyone else.",
    trialTitle: 'Try the sales journey yourself', trialRegister: 'Register your store and start setup',
    featTitle: 'Everything you need to sell from one place',
    featSub: "Capabilities of OneNest's current trial build - try them with demo data; the parts still being activated are clearly tagged.",
    f1t: 'Arabic sales assistant', f1tag: 'simulation', f1p: 'Answers customer questions in their dialect and suggests replies you can review and edit before sending.',
    f2t: 'One inbox', f2p: 'All your customer conversations in one place, with the order summary and approval on the same screen.',
    f3t: 'Complete COD orders', f3p: 'From summary to customer consent to merchant confirmation to manual payment review - every step recorded and reviewable.',
    f4t: 'Products, stock and alerts', f4p: 'Record your products, prices and stock thresholds; the alert reaches you inside the dashboard as soon as something runs low.',
    f5t: 'A customer record from your orders', f5p: 'Your customers are folded automatically from recorded orders: order count, recorded total and verified paid.',
    f6t: 'Content scheduling and delegated publishing', f6tag: 'simulation', f6p: 'Plan posts with ready templates and review before publishing - real publishing runs only with your authorization after channels are connected.',
    f7t: 'Overview and reports', f7p: 'Sales, orders, conversations and what needs you now - all on the first page you open.',
    f8t: 'Your team and permissions', f8p: 'Add team members with precise section permissions; only the owner can mark payments and manage members.',
    howTitle: 'Get it running in 3 steps', howSub: 'Start with the isolated trial without registering, then register your store with demo data until you are sure the journey fits.',
    s1t: 'Register your store', s1p: 'A trial account in a minute, no card and no commitment.',
    s2t: 'Add your products and prices', s2p: 'The assistant sticks to exactly what you record - your price, your hours, your way.',
    s3t: 'Try the assistant yourself', s3p: 'Talk to it as if you were a customer before it works with your customers, and review every reply.',
    faqTitle: 'Frequently asked questions',
    q1: 'Is the assistant real AI?', a1: 'The current trial build uses fixed simulated replies so you can try the full journey. The real agent connected to an AI provider is verified and tested before any live use, and we will not call it AI before it proves itself in front of you.',
    q2: 'Do I need to connect Facebook or Instagram?', a2: 'Not yet. Direct social-page connection is being set up; the current trial is fully local with no external channel.',
    q3: 'Is my data and my customers\' data safe?', a3: 'Every brand is fully isolated at the database level, and your team gets section permissions you grant. Your data is never shared with another brand.',
    q4: 'Is there a commitment or subscription?', a4: 'The trial is free with trial credit, no card. Commercial pricing will be announced clearly before any paid operation.',
    finalTitle: 'Ready to see your store <em>with a sales assistant?</em>', finalSub: 'Try the demo chat now, or register your store and start setup with demo data.', finalCta: 'Start the free trial',
    navPricing: 'Pricing',
    priceTitle: 'Clear point packages, no surprises',
    priceSub: 'Start with a free package and scale with your work - one point for one pound. Paid subscriptions go live with the commercial launch.',
    pkgFreeTag: 'Free trial', pkgBundle: 'Package', pkgPopular: 'Most popular', pkgUnit: 'points', pkgEGP: 'EGP', pkgCta: 'Start the trial',
    pkgFree1: 'As soon as you open your account', pkgFree2: 'Valid for 90 days',
    pkgR1: '~ 3,333 assistant replies', pkgR2: '~ 6,666 assistant replies', pkgR3: '~ 13,333 assistant replies', pkgR4: '~ 33,333 assistant replies',
    useTitle: 'Price per use', useUnit: 'One point = EGP 1.',
    u1: 'Assistant reply to a message', u2: 'Voice-note transcription', u3: 'Stage in ad design', u4: 'Ad image',
    u5: 'Voice-over', u6: 'Step in a smart campaign', u7: 'Online creatives research', u8: 'Caption writing',
    pkgUnit2a: 'points', pkgUnit2b: 'points', pkgUnit2c: 'points', pkgUnit2d: 'points', pkgUnit2e: 'points', pkgUnit2f: 'points', pkgUnit2g: 'points', pkgUnit2h: 'points',
    useFree: 'Free: comment replies, campaign launch, post publishing.',
    footBlurb: 'An Arabic platform that helps brand owners turn customer messages into orders - with full control and full clarity.',
    footProduct: 'Product', footLegal: 'Legal',
    footRights: 'OneNest 2026 ©, all rights reserved', footTag: 'Made for the Arab merchant', footLegalNote: 'Privacy and terms pages will be published before commercial launch. The platform is currently a private trial.',
  },
};

const root = document.documentElement;
const langBtn = document.getElementById('langToggle');
const themeBtn = document.getElementById('themeToggle');

function applyLang(lang) {
  const dict = I18N[lang] || I18N.ar;
  root.lang = lang;
  root.dir = lang === 'ar' ? 'rtl' : 'ltr';
  document.querySelectorAll('[data-i18n]').forEach((el) => { if (dict[el.dataset.i18n] != null) el.textContent = dict[el.dataset.i18n]; });
  document.querySelectorAll('[data-i18n-html]').forEach((el) => { if (dict[el.dataset.i18nHtml] != null) el.innerHTML = dict[el.dataset.i18nHtml]; });
  document.querySelectorAll('[data-i18n-ph]').forEach((el) => { if (dict[el.dataset.i18nPh] != null) el.placeholder = dict[el.dataset.i18nPh]; });
  document.querySelectorAll('[data-i18n-aria]').forEach((el) => { if (dict[el.dataset.i18nAria] != null) el.setAttribute('aria-label', dict[el.dataset.i18nAria]); });
  if (dict.docTitle != null) document.title = dict.docTitle;
  const narrow = matchMedia('(max-width: 640px)').matches;
  document.querySelectorAll('[data-i18n-sm]').forEach((el) => {
    const key = narrow && dict[el.dataset.i18nSm] != null ? el.dataset.i18nSm : el.dataset.i18n;
    if (dict[key] != null) el.textContent = dict[key];
  });
  langBtn.textContent = lang === 'ar' ? 'EN' : 'ع';
  try { localStorage.setItem('hd-lang', lang); } catch {}
  renderTrial();
}
function applyTheme(theme) {
  root.dataset.theme = theme;
  themeBtn.textContent = theme === 'dark' ? '☀' : '☾';
  try { localStorage.setItem('hd-theme', theme); } catch {}
}

let lang = 'ar', theme = 'light';
try {
  lang = localStorage.getItem('hd-lang') || 'ar';
  theme = localStorage.getItem('hd-theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
} catch {}
// معاملات URL تتغلب (مشاركة رابط بلغة/وضع محدد، ولقطات التحقق)
const q = new URLSearchParams(location.search);
if (q.get('lang') === 'en' || q.get('lang') === 'ar') lang = q.get('lang');
if (q.get('theme') === 'dark' || q.get('theme') === 'light') theme = q.get('theme');
let trialState = OneNestTrial.initial();
let trialTab = 'Chat';
function trialDict() { return I18N[root.lang] || I18N.ar; }
function setTrialTab(tab) {
  trialTab = tab;
  for (const name of ['Chat', 'Products', 'Orders']) {
    const btn = document.getElementById('trialTab' + name);
    const panel = document.getElementById('trialPanel' + name);
    if (btn) { btn.classList.toggle('on', name === tab); btn.setAttribute('aria-selected', name === tab ? 'true' : 'false'); }
    if (panel) panel.hidden = name !== tab;
  }
  renderTrial();
}
function renderTrial() {
  const log = document.getElementById('trialMessages');
  const actions = document.getElementById('trialActions');
  if (!log || !actions) return;
  const d = trialDict();
  const out = OneNestTrial.view(trialState, root.lang);
  log.replaceChildren(); actions.replaceChildren();
  for (const item of out.messages) {
    const bubble = document.createElement('p');
    bubble.className = 'trial-bubble ' + item.who;
    bubble.textContent = item.text;
    log.append(bubble);
  }
  for (const item of out.chips) {
    const button = document.createElement('button'); button.type = 'button';
    button.className = 'hd-btn' + (item.key === 'reset' ? '' : ' primary');
    button.dataset.trialAction = item.key; button.textContent = item.label;
    button.addEventListener('click', () => { trialState = OneNestTrial.press(trialState, item.key, root.lang); renderTrial(); });
    actions.append(button);
  }
  actions.setAttribute('aria-label', root.lang === 'ar' ? 'خيارات المحاكاة' : 'Simulation choices');
  log.scrollTop = log.scrollHeight;
  const quota = document.getElementById('trialQuota');
  if (quota) quota.textContent = out.quotaText;
  const input = document.getElementById('trialInput');
  const send = document.getElementById('trialSend');
  if (input) input.disabled = out.quota <= 0;
  if (send) send.disabled = out.quota <= 0;
  // products tab: catalog rendered from the same fixtures the chat uses
  const grid = document.getElementById('trialProducts');
  if (grid) {
    grid.replaceChildren();
    for (const p of out.catalog) {
      const card = document.createElement('div'); card.className = 'trial-product';
      const title = document.createElement('strong'); title.textContent = p.name;
      const price = document.createElement('span'); price.className = 'trial-price';
      price.textContent = (root.lang === 'ar' ? '' : 'EGP ') + p.price + (root.lang === 'ar' ? ' ج' : '');
      const avail = document.createElement('span');
      avail.className = 'trial-avail' + (p.available ? '' : ' off');
      avail.textContent = p.available ? '' : d.trialUnavailable;
      const ask = document.createElement('button'); ask.type = 'button'; ask.className = 'hd-btn'; ask.textContent = d.trialAsk;
      ask.addEventListener('click', () => { trialState = OneNestTrial.press(trialState, '#price:' + p.id, root.lang); setTrialTab('Chat'); });
      const order = document.createElement('button'); order.type = 'button'; order.className = 'hd-btn primary'; order.textContent = d.trialOrderCta;
      if (!p.available) order.disabled = true;
      order.addEventListener('click', () => { trialState = OneNestTrial.press(trialState, '#order:' + p.id, root.lang); setTrialTab('Chat'); });
      card.append(title, price, avail, ask, order);
      grid.append(card);
    }
  }
  // orders tab: trial orders recorded inside the simulation session only
  const ordersEl = document.getElementById('trialOrders');
  if (ordersEl) {
    ordersEl.replaceChildren();
    if (!out.orders.length) {
      const empty = document.createElement('p'); empty.className = 'hd-sub'; empty.textContent = d.trialOrdersEmpty;
      ordersEl.append(empty);
    }
    for (const o of out.orders) {
      const row = document.createElement('div'); row.className = 'trial-order';
      const product = out.catalog.find(p => p.id === o.productId);
      row.textContent = `${o.id} · ${product ? product.name : o.productId} × ${o.qty} · ${root.lang === 'ar' ? '' : 'EGP '}${o.total}${root.lang === 'ar' ? ' ج' : ''}`;
      ordersEl.append(row);
    }
  }
}
const trialForm = document.getElementById('trialForm');
if (trialForm) {
  trialForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const input = document.getElementById('trialInput');
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    trialState = OneNestTrial.sendText(trialState, text, root.lang);
    renderTrial();
  });
  for (const name of ['Chat', 'Products', 'Orders']) {
    const btn = document.getElementById('trialTab' + name);
    if (btn) btn.addEventListener('click', () => setTrialTab(name));
  }
}
applyLang(lang);
applyTheme(theme);
addEventListener('resize', () => applyLang(lang));
langBtn.addEventListener('click', () => applyLang(root.lang === 'ar' ? 'en' : 'ar'));
themeBtn.addEventListener('click', () => applyTheme(root.dataset.theme === 'dark' ? 'light' : 'dark'));
