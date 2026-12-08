// Anonymous demo-store trial. Fixed rules over a local demo catalog: no live AI,
// no network, no storage, no accounts, no real orders. Free text is matched by
// keyword intents only; everything the assistant says is composed from the
// fixtures below and stays labeled as simulation.
(() => {
  const QUOTA = 30;
  const SHIPPING = 70; // مثال ثابت للشحن داخل المحاكاة
  const CATALOG = [
    { id: 'hoodie', kw: ['هودي', 'hoodie'], name: { ar: 'هودي شتوي', en: 'winter hoodie' }, price: 500, available: true },
    { id: 'tshirt', kw: ['تيشيرت', 'tshirt', 't-shirt', 't shirt'], name: { ar: 'تيشيرت قطن', en: 'cotton T-shirt' }, price: 350, available: true },
    { id: 'mug', kw: ['مج', 'كوب', 'mug', 'cup'], name: { ar: 'مج حراري', en: 'thermal mug' }, price: 200, available: true },
    { id: 'bag', kw: ['شنطة', 'شنطه', 'bag', 'backpack'], name: { ar: 'شنطة لابتوب', en: 'laptop backpack' }, price: 550, available: true },
    { id: 'watch', kw: ['ساعة', 'ساعه', 'watch'], name: { ar: 'ساعة يد كلاسيك', en: 'classic wrist watch' }, price: 900, available: false },
  ];
  const COPY = {
    ar: {
      intro: 'أهلاً بيك! أنا نبيه. قولّي بتدوّر على إيه ونشوف المناسب ليك سوا. بس عشان نبقى واضحين: دي محاكاة محلية بقواعد ثابتة ومنتجات تجريبية، مش نموذج ذكاء اصطناعي حي ولا بتتعلم من كلامك. تقدر تسألني عن السعر والشحن أو تجرّب تطلب.',
      fallback: 'المحاكاة دي بتفهم أسئلة عن منتجات المتجر التجريبي وأسعارها والشحن والطلب بس. جرّب أحد الاختيارات الجاهزة تحت.',
      catalogList: list => 'منتجات المتجر التجريبي:\n' + list + '\nالأسعار أمثلة ثابتة للمحاكاة. اسأل عن أي منتج بالاسم.',
      item: p => `• ${p.name.ar}: ${p.price} ج${p.available ? '' : ' (مش متاح دلوقتي)'}`,
      price: p => p.available
        ? `${p.name.ar} متاح. سعره في المحاكاة ${p.price} ج. الأسعار أمثلة ثابتة، ومش بنعرض أعداد المخزون الداخلية للمتسوق.`
        : `${p.name.ar} مش متاح دلوقتي في المتجر التجريبي. اسأل عن منتج تاني.`,
      shipping: `الشحن في المحاكاة ${SHIPPING} ج لأي محافظة، والتوصيل المثالي ٢-٤ أيام. أرقام ثابتة للتجربة فقط.`,
      greet: 'أهلًا بيك! اسأل عن منتجات المتجر التجريبي أو اطلب تجربة أوردر.',
      askProduct: 'تحب تطلب أنهي منتج من المتجر التجريبي؟',
      askQty: p => `تمام! ${p.name.ar} بـ ${p.price} ج في المحاكاة. اختار كمية تجريبية:`,
      summary: (p, q) => `ملخص تجريبي: ${p.name.ar} × ${q}. المنتجات ${q * p.price} ج + شحن ${SHIPPING} ج = ${q * p.price + SHIPPING} ج. بيانات العميل هنا وهمية ومحددة مسبقًا: عميل تجريبي، عنوان تجريبي بالقاهرة، ودفع عند الاستلام. لا تدخل أي اسم أو رقم أو عنوان حقيقي.`,
      consent: 'هل توافق على هذا الملخص التجريبي؟ الموافقة تسجل طلبًا تجريبيًا داخل المحاكاة فقط، ولا تنشئ طلبًا حقيقيًا ولا تسجل دفعًا.',
      complete: o => `اتسجل طلبك التجريبي ${o.id} داخل المحاكاة فقط. لا طلب حقيقي، ولا خصم مخزون أو رصيد، ولا رسالة خارجية. تقدر تشوفه في تابة الأوردرات التجريبية.`,
      cancelled: 'اتلغى الطلب التجريبي. اسأل عن أي منتج أو اطلب من جديد.',
      quotaOut: 'خلصت رسايل جلسة المحاكاة. ابدأ من جديد لو حبيت تكمل تجربة.',
      chipsIdle: [['#catalog', 'عندكم إيه؟'], ['#price:hoodie', 'بكام الهودي؟'], ['#shipping', 'الشحن بكام؟'], ['#order', 'عايز أطلب']],
      chipsQty: [['#qty:1', 'قطعة'], ['#qty:2', 'قطعتين'], ['#qty:3', '٣ قطع'], ['#cancel', 'إلغاء']],
      chipsConfirm: [['#confirm', 'أوافق على الملخص التجريبي'], ['#cancel', 'إلغاء']],
      reset: 'ابدأ من جديد', quotaLeft: n => `رسايل متبقية في جلسة المحاكاة: ${n}`,
      chipCatalog: 'عندكم إيه؟', chipShipping: 'الشحن بكام؟', chipOrder: 'عايز أطلب', chipPrice: p => `بكام ${p.name.ar}؟`,
      userQty: n => ({ 1: 'قطعة', 2: 'قطعتين', 3: '٣ قطع' }[n] || String(n)),
      userConfirm: 'أوافق على الملخص التجريبي', userCancel: 'إلغاء',
    },
    en: {
      intro: 'Hi! I am Nabih in a local simulation with fixed rules over a demo catalog, not a live AI model. Ask me about products, prices and shipping, or try placing an order.',
      fallback: 'This simulation only understands questions about the demo store products, prices, shipping and ordering. Try one of the preset choices below.',
      catalogList: list => 'Demo store products:\n' + list + '\nPrices are fixed simulation examples. Ask about any product by name.',
      item: p => `• ${p.name.en}: EGP ${p.price}${p.available ? '' : ' (unavailable now)'}`,
      price: p => p.available
        ? `The ${p.name.en} is available. Its simulation price is EGP ${p.price}. Prices are fixed examples, and shoppers never see internal stock counts.`
        : `The ${p.name.en} is unavailable in the demo store right now. Ask about another product.`,
      shipping: `Simulation shipping is EGP ${SHIPPING} to any governorate, with an example 2-4 day delivery. Fixed trial numbers only.`,
      greet: 'Hello! Ask about the demo store products or try a demo order.',
      askProduct: 'Which demo store product would you like to order?',
      askQty: p => `Sure! The ${p.name.en} is EGP ${p.price} in this simulation. Choose a demo quantity:`,
      summary: (p, q) => `Demo summary: ${p.name.en} × ${q}. Items EGP ${q * p.price} + shipping EGP ${SHIPPING} = EGP ${q * p.price + SHIPPING}. Use only fictional customer details in this demonstration.`,
      consent: 'Do you agree to this demo summary? Agreement records a trial order inside the simulation only. It does not create a real order or record a payment.',
      complete: o => `Your trial order ${o.id} was recorded inside the simulation only. No actual order, stock deduction, credit charge or external message exists. You can see it in the trial orders tab.`,
      cancelled: 'Trial order cancelled. Ask about any product or order again.',
      quotaOut: 'This simulation session is out of messages. Start again if you want to keep trying.',
      chipsIdle: [['#catalog', 'What do you have?'], ['#price:hoodie', 'Hoodie price?'], ['#shipping', 'Shipping cost?'], ['#order', 'I want to order']],
      chipsQty: [['#qty:1', 'One'], ['#qty:2', 'Two'], ['#qty:3', 'Three'], ['#cancel', 'Cancel']],
      chipsConfirm: [['#confirm', 'I agree to the demo summary'], ['#cancel', 'Cancel']],
      reset: 'Start again', quotaLeft: n => `Simulation session messages left: ${n}`,
      chipCatalog: 'What do you have?', chipShipping: 'Shipping cost?', chipOrder: 'I want to order', chipPrice: p => `${p.name.en} price?`,
      userQty: n => ({ 1: 'One', 2: 'Two', 3: 'Three' }[n] || String(n)),
      userConfirm: 'I agree to the demo summary', userCancel: 'Cancel',
    },
  };
  const norm = s => String(s || '').toLowerCase()
    .replace(/[ً-ْ]/g, '')
    .replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ؤ/g, 'و').replace(/[؟?!.,،]/g, ' ').trim();
  const findProduct = t => CATALOG.find(p => p.kw.some(k => norm(t).includes(norm(k))) || norm(t).includes(norm(p.name.ar)) || norm(t).includes(norm(p.name.en)));
  const has = (t, ...words) => words.some(w => norm(t).includes(norm(w)));

  const initial = () => ({ stage: 'idle', messages: [], orders: [], quota: QUOTA, product: null, qty: 0, seq: 0, details: {} });
  const copy = lang => COPY[lang] || COPY.ar;

  // push user + agent lines, burn one quota unit
  function say(state, userText, agentText) {
    const m = [...state.messages];
    if (userText) m.push({ who: 'user', text: userText });
    if (agentText) m.push({ who: 'agent', text: agentText });
    return { ...state, messages: m, quota: Math.max(0, state.quota - 1) };
  }
  function orderId(state) { return 'TRIAL-' + String(state.seq + 1).padStart(4, '0'); }

  function answer(state, userText, lang) {
    const c = copy(lang);
    if(state.stage==='collect_details'&&!has(userText,'الغاء','cancel'))return collectDetails(state,userText,lang);
    const product = findProduct(userText);
    const wantsOrder = has(userText, 'اطلب', 'عايز اشتري', 'order', 'buy', 'اشتري');
    if (has(userText, 'الغاء', 'cancel')) return say({ ...state, stage: 'idle', product: null, details:{} }, userText, c.cancelled);
    // informational intents work at any journey stage
    if (!wantsOrder && has(userText, 'شحن', 'توصيل', 'shipping', 'deliver')) return say(state, userText, c.shipping);
    if (has(userText, 'عندكم', 'عندك', 'منتجات', 'catalog', 'products', 'what do you have')) return say(state, userText, c.catalogList(CATALOG.map(p => c.item(p)).join('\n')));
    // journey stages
    if (state.stage === 'choose_qty') {
      const n = has(userText, '3', '٣', 'three', 'تلاته', 'ثلاثة') ? 3 : has(userText, '2', '٢', 'two', 'اتنين', 'اثنين') ? 2 : has(userText, '1', '١', 'one', 'واحده', 'واحدة') ? 1 : 0;
      if (n) return toSummary(state, userText, n, lang);
      return say(state, userText, c.askQty(CATALOG.find(p => p.id === state.product)));
    }
    if (state.stage === 'confirm') {
      if (has(userText,'العنوان','رقمي','الموبايل','اسمي','address','mobile','phone','name')) return collectDetails({...state,stage:'collect_details'},userText,lang);
      if (has(userText, 'اوافق', 'موافق', 'agree', 'confirm', 'تمام')) return confirmOrder(state, userText, lang);
      return say(state, userText, c.consent);
    }
    if (wantsOrder) {
      if (product && product.available) return { ...say(state, userText, c.askQty(product)), stage: 'choose_qty', product: product.id };
      if (product) return say(state, userText, c.price(product));
      return { ...say(state, userText, c.askProduct), stage: 'choose_product' };
    }
    if (state.stage === 'choose_product') {
      if (product && product.available) return { ...say(state, userText, c.askQty(product)), stage: 'choose_qty', product: product.id };
      if (product) return say({ ...state, stage: 'idle' }, userText, c.price(product));
      return say(state, userText, c.askProduct);
    }
    if (product) return say(state, userText, c.price(product));
    if (has(userText, 'سلام', 'اهلا', 'هاي', 'hello', 'hi ', 'hey')) return say(state, userText, c.greet);
    return say(state, userText, c.fallback);
  }
  function toSummary(state, userText, qty, lang) {
    if(!Number.isInteger(qty)||qty<1||qty>3)return state;
    const next={...state,qty,stage:'collect_details',details:{}};
    return say(next,userText,lang==='ar'?'تمام، ابعت بيانات وهمية للتجربة بس: الاسم، رقم موبايل مصري، المحافظة، والعنوان بالتفصيل (شارع، عمارة، دور).':'Use fictional details only: name, Egyptian mobile, governorate, and detailed street/building/floor address.');
  }
  function collectDetails(state,text,lang){
    const ar=lang==='ar';const d={...state.details};
    const normalized=String(text).replace(/[٠-٩]/g,ch=>String('٠١٢٣٤٥٦٧٨٩'.indexOf(ch))).replace(/[۰-۹]/g,ch=>String('۰۱۲۳۴۵۶۷۸۹'.indexOf(ch)));
    const phone=normalized.match(/(?<![0-9])(?:\+?20[ -]?)?0?1[0-9 -]{7,}(?![0-9])/)?.[0]?.replace(/[^0-9]/g,'');
    let badPhone=false;if(phone){const local=phone.startsWith('20')?'0'+phone.slice(2):phone;if(/^01[0125][0-9]{8}$/.test(local))d.phone=local;else{d.phone=null;badPhone=true;}}
    const name=text.match(/(?:اسمي|الاسم|name)\s*[:：]?\s*([^،,\n]+)/i)?.[1]?.trim();if(name&&name.length>=3)d.name=name.slice(0,80);
    const gov=text.match(/(?:المحافظة|المحافظه|governorate)\s*[:：]?\s*([^،,\n]+)/i)?.[1]?.trim()||(['القاهرة','الغربية','الإسكندرية','الجيزة'].find(x=>text.includes(x)));if(gov)d.governorate=gov.slice(0,80);
    const address=text.match(/(?:العنوان|address)\s*[:：]?\s*([^\n]+)/i)?.[1]?.trim();if(address)d.address=address.slice(0,400);
    const detailed=d.address&&/(شارع|street|\bst\b)/i.test(d.address)&&/(عمارة|عماره|عقار|مبنى|building|house)/i.test(d.address)&&/(دور|طابق|floor)/i.test(d.address)&&/\d|[٠-٩]/.test(d.address);
    const missing=[];if(!d.name)missing.push(ar?'الاسم':'name');if(!d.phone)missing.push(ar?'الموبايل':'mobile');if(!d.governorate)missing.push(ar?'المحافظة':'governorate');if(!detailed)missing.push(ar?'العنوان بالتفصيل: الشارع ورقم العمارة والدور':'street, building number and floor');
    const next={...state,details:d};
    if(missing.length){const prefix=badPhone?(ar?'رقم الموبايل مش كامل أو مش بصيغة مصرية صحيحة. محتاج 11 رقم يبدأ بـ010 أو011 أو012 أو015. ':'That mobile is incomplete or invalid. Use an 11-digit Egyptian mobile starting 010, 011, 012 or 015. '):'';return say(next,text,prefix+(ar?'كمّل البيانات دي يا فندم: ':'Please complete: ')+missing.join(ar?'، ':', '));}
    const product=CATALOG.find(x=>x.id===state.product);const summary=ar?`ملخص تجريبي: ${product.name.ar} × ${state.qty}، الإجمالي ${state.qty*product.price+SHIPPING} ج بالشحن. ${d.name}، ${d.phone}، ${d.governorate}، ${d.address}.`:`Demo summary: ${product.name.en} × ${state.qty}, EGP ${state.qty*product.price+SHIPPING} including shipping. ${d.name}, ${d.phone}, ${d.governorate}, ${d.address}.`;
    const out=say({...next,stage:'confirm'},text,summary);return {...out,messages:[...out.messages,{who:'agent',text:copy(lang).consent}]};
  }
  function confirmOrder(state, userText, lang) {
    const c = copy(lang);
    const p = CATALOG.find(x => x.id === state.product);
    const order = { id: orderId(state), productId: p.id, qty: state.qty, total: state.qty * p.price + SHIPPING, currency: 'EGP', simulated: true };
    const s = say(state, userText, c.complete(order));
    return { ...s, stage: 'idle', product: null, qty: 0, details:{}, seq: state.seq + 1, orders: [...state.orders, order] };
  }

  // exhaustion: one honest notice, then blocked sends are no-ops
  function withNotice(next, lang) {
    if (next.quota > 0 || next.notified) return next;
    return { ...next, messages: [...next.messages, { who: 'agent', text: copy(lang).quotaOut }], notified: true };
  }
  // free text entry
  function sendText(state, text, lang = 'ar') {
    const t = String(text || '').trim();
    if (!t || t.length > 500) return state;
    if (state.quota <= 0) return state.notified ? state : withNotice(state, lang);
    return withNotice(answer(state, t.slice(0, 500), lang), lang);
  }

  // chip entry: keys mirror what a shopper would type, rendered as user bubbles
  function press(state, key, lang = 'ar') {
    const c = copy(lang);
    if (key === 'reset') return initial();
    if (state.quota <= 0) return state.notified ? state : withNotice(state, lang);
    return withNotice(dispatch(state, key, lang, c), lang);
  }
  function dispatch(state, key, lang, c) {
    if(key==='#details-demo'&&state.stage==='collect_details')return collectDetails(state,lang==='ar'?'اسمي عميل تجريبي، الموبايل 01012345678، المحافظة القاهرة، العنوان شارع تجريبي عمارة 10 الدور الثاني':'name Demo Shopper, mobile 01012345678, governorate Cairo, address Demo street building 10 floor 2',lang);
    if (key === '#catalog') return answer(state, c.chipCatalog, lang);
    if (key === '#shipping') return answer(state, c.chipShipping, lang);
    if (key === '#order') return answer(state, c.chipOrder, lang);
    if (key.startsWith('#price:')) { const p = CATALOG.find(x => x.id === key.slice(7)); return p ? answer(state, c.chipPrice(p), lang) : state; }
    if (key.startsWith('#order:')) { const p = CATALOG.find(x => x.id === key.slice(7)); if (!p) return state; if (!p.available) return answer(state, c.chipPrice(p), lang); return answer(state, (lang === 'ar' ? 'عايز اطلب ' : 'I want to order the ') + p.name[lang] || p.name.ar, lang); }
    if (key.startsWith('#qty:') && state.stage === 'choose_qty') return toSummary(state, c.userQty(+key.slice(5)), +key.slice(5), lang);
    if (key === '#confirm' && state.stage === 'confirm') return confirmOrder(state, c.userConfirm, lang);
    if (key === '#cancel') return answer(state, c.userCancel, lang);
    return state;
  }

  function chipsFor(state, lang) {
    const c = copy(lang);
    let base;
    if (state.stage === 'choose_qty') base = c.chipsQty;
    else if (state.stage === 'confirm') base = c.chipsConfirm;
    else if(state.stage==='collect_details')base=[["#details-demo",lang==='ar'?'بيانات وهمية مكتملة':'Complete fictional details'],['#cancel',lang==='ar'?'إلغاء':'Cancel']];
    else if (state.stage === 'choose_product') base = CATALOG.filter(p => p.available).map(p => ['#order:' + p.id, p.name[lang] || p.name.ar]);
    else base = c.chipsIdle;
    return [...base, ['reset', c.reset]].map(([key, label]) => ({ key, label }));
  }

  function view(state, lang = 'ar') {
    const c = copy(lang);
    const intro = [{ who: 'agent', text: c.intro }];
    return {
      messages: [...intro, ...state.messages],
      chips: chipsFor(state, lang),
      quota: state.quota,
      quotaText: c.quotaLeft(state.quota),
      orders: state.orders,
      catalog: CATALOG.map(p => ({ id: p.id, name: p.name[lang] || p.name.ar, price: p.price, available: p.available, currency: 'EGP' })),
      summary: state.stage === 'confirm' ? { qty: state.qty, total: state.qty * (CATALOG.find(p => p.id === state.product) || { price: 0 }).price + SHIPPING, currency: 'EGP', simulated: true } : null,
    };
  }
  globalThis.OneNestTrial = Object.freeze({ initial, sendText, press, view, catalog: CATALOG, quota: QUOTA });
})();
