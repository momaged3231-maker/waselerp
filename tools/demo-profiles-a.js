/* Demo profile data — computer shop, diving centre, hotel, café. */
/* eslint-disable no-console */

module.exports = [
  {
    key: 'techzone',
    companyName: 'تك زون للكمبيوتر والإكسسوارات والصيانة',
    ownerName: 'أحمد كمال',
    phone: '0223807000',
    address: 'المعادي، شارع 9، القاهرة',
    footer: 'شكراً لتعاملكم مع تك زون — صيانة مضمونة 6 أشهر',
    branches: [
      { code: 'MAIN', name: 'تك زون — المعادي (كمبيوتر وإكسسوارات)', address: 'المعادي، شارع 9', phone: '0223807000', city: 'القاهرة' },
      { code: 'TZ2', name: 'تك زون — المقطم (موبايل وصيانة)', address: 'المقطم، شارع 9', phone: '0225089000', city: 'القاهرة' },
    ],
    accounts: [
      { name: 'بنك القاهرة — المعادي', type: 2, bankName: 'بنك القاهرة', accountNo: 'EG380190000000000012345678', openingBalance: 150000, branch: 0 },
      { name: 'بطاقات الدفع — تك زون', type: 3, accountNo: 'TZ-CARD-01', openingBalance: 0, branch: 0 },
      { name: 'فودافون كاش — تك زون', type: 4, openingBalance: 8000, branch: 0 },
      { name: 'خزينة فرع المقطم', type: 1, openingBalance: 18000, branch: 1 },
      { name: 'بنك القاهرة — المقطم', type: 2, bankName: 'بنك القاهرة', accountNo: 'EG010000000000002200000001', openingBalance: 70000, branch: 1 },
    ],
    categories: ['أجهزة كمبيوتر ولابتوب', 'شاشات وإكسسوارات', 'موبايلات', 'قطع غيار', 'خدمات الصيانة'],
    items: [
      ['TZ-LAP-DELL', 'لابتوب Dell Latitude 14', 'أجهزة كمبيوتر ولابتوب', 'PCS', 22000, 25500, 14, { branch: 0 }],
      ['TZ-PC-GAMER', 'كمبيوتر تجميع جيمنج RTX', 'أجهزة كمبيوتر ولابتوب', 'PCS', 18500, 22000, 14, { branch: 0 }],
      ['TZ-MON-27', 'شاشة 27 بوصة QHD', 'شاشات وإكسسوارات', 'PCS', 4200, 4950, 14, { branch: 0 }],
      ['TZ-KEY-MOUSE', 'طقم كيبورد وماوس لاسلكي', 'شاشات وإكسسوارات', 'PCS', 520, 720, 14, { branch: 0, units: [['BOX', 10, 6900]] }],
      ['TZ-PRN-HP', 'طابعة HP LaserJet Pro', 'شاشات وإكسسوارات', 'PCS', 6500, 7600, 14, { branch: 0 }],
      ['TZ-SSD-1TB', 'هارد SSD سعة 1TB', 'شاشات وإكسسوارات', 'PCS', 1250, 1650, 14, { branch: 0 }],
      ['TZ-RAM-16', 'ذاكرة DDR4 سعة 16GB', 'شاشات وإكسسوارات', 'PCS', 1450, 1950, 14, { branch: 0 }],
      ['TZ-SVC-FIX', 'صيانة لابتوب — فحص وتشخيص', 'خدمات الصيانة', 'SVC', 0, 150, 14, { branch: 0, service: true }],
      ['TZ-SVC-INST', 'تركيب وتوصيل كمبيوتر', 'خدمات الصيانة', 'SVC', 0, 200, 14, { branch: 0, service: true }],
      ['TZ-SVC-UPG', 'ترقية هارد ورامات', 'خدمات الصيانة', 'SVC', 0, 350, 14, { branch: 0, service: true }],
      ['TZ-MOB-S24', 'موبايل Samsung Galaxy S24', 'موبايلات', 'PCS', 33000, 37500, 14, { branch: 1 }],
      ['TZ-MOB-A55', 'موبايل Samsung Galaxy A55', 'موبايلات', 'PCS', 11500, 13400, 14, { branch: 1 }],
      ['TZ-MOB-R13', 'موبايل Xiaomi Redmi 13C', 'موبايلات', 'PCS', 5200, 6200, 14, { branch: 1 }],
      ['TZ-ACC-CHG', 'شاحن سريع 65W', 'شاشات وإكسسوارات', 'PCS', 420, 620, 14, { branch: 1, units: [['BOX', 20, 11800]] }],
      ['TZ-ACC-CASE', 'جراب حماية للجوال', 'شاشات وإكسسوارات', 'PCS', 60, 110, 14, { branch: 1, units: [['BOX', 30, 3100]] }],
      ['TZ-ACC-BT', 'هيدفون بلوتوث', 'شاشات وإكسسوارات', 'PCS', 520, 750, 14, { branch: 1 }],
      ['TZ-SPR-SCR', 'شاشة موبايل بديلة', 'قطع غيار', 'PCS', 850, 1250, 0, { branch: 1 }],
      ['TZ-SPR-BAT', 'بطارية موبايل أصلية', 'قطع غيار', 'PCS', 280, 450, 0, { branch: 1 }],
      ['TZ-SVC-SCR', 'استبدال شاشة موبايل', 'خدمات الصيانة', 'SVC', 0, 600, 14, { branch: 1, service: true }],
    ],
    customers: [
      ['مكتب الأهرام للمحاسبة', '01211111101', 'المعادي، شارع 9', 200000],
      ['شركة النيل للأنظمة', '01211111102', 'التجمع الخامس', 500000],
      ['صيدلية الشفاء', '01211111103', 'المقطم', 120000],
      ['مقهى Laptop Zone', '01211111104', 'المعادي', 80000],
      ['مركز Classe الطبي', '01211111106', 'المعادي', 300000],
      ['متجر Horizon', '01211111107', 'مدينة نصر', 400000],
      ['د. هالة — عميل صيانة', '01000000000', 'المقطم', 30000],
      ['مهندس/أحمد رشاد', '01001234567', 'القاهرة', 50000],
    ],
    suppliers: [
      ['الموزع المعتمد — Dell وHP مصر', '01222222201', 'القاهرة', 400000],
      ['موزع الموبايلات — الدلتا', '01222222204', 'العتبة', 500000],
    ],
    staff: [
      { userName: 'mhmudqd', fullName: 'محمود القاضي', jobTitle: 'كاشير', role: 'كاشير', dept: 'المبيعات', branch: 0, cashier: true },
      { userName: 'sarnam', fullName: 'سارة نعم', jobTitle: 'مهندسة صيانة كمبيوتر', role: 'مندوب مبيعات', dept: 'الصيانة', branch: 0, rep: true },
      { userName: 'yasmshq', fullName: 'ياسمين شقيق', jobTitle: 'مهندسة صيانة موبايل', role: 'مندوب مبيعات', dept: 'الصيانة', branch: 1, rep: true },
    ],
    async extra(ctx) {
      const { http, between, daysAgo } = ctx;
      const laptop = await http('POST', '/maintenance/products', { name: 'لابتوب' }, ctx);
      const mobile = await http('POST', '/maintenance/products', { name: 'موبايل' }, ctx);
      const dell = await http('POST', '/maintenance/models', { productId: laptop.productId, name: 'Dell Latitude 5520' }, ctx);
      const iphone = await http('POST', '/maintenance/models', { productId: mobile.productId, name: 'iPhone 13' }, ctx);
      const ticket1 = await http('POST', '/maintenance/tickets', {
        customerName: 'مكتب الأهرام للمحاسبة', phone: '01211111101',
        productId: laptop.productId, modelId: dell.modelId,
        productCondition: 'لا يعمل بالشاحن', customerNotes: 'البطارية لا تشحن',
        estimatedCost: 1200, paidAmount: 400, cashAccountId: ctx.drawer.cashAccountId,
      }, ctx);
      await http('POST', `/maintenance/tickets/${ticket1.ticketId}/inspect`, {
        engineerId: ctx.staffByUser['sarnam']?.userId ?? ctx.userId,
        inspectionStatus: 3, checkReport: 'تلف البطارية — استبدال', actualCost: 900,
        parts: [{ itemId: ctx.byCode['TZ-SSD-1TB'].itemId, quantity: 1 }],
      }, ctx);
      const branch2 = { ...ctx, branchId: ctx.branches[1].branchId };
      const ticket2 = await http('POST', '/maintenance/tickets', {
        customerName: 'د. هالة', phone: '01000000000',
        productId: mobile.productId, modelId: iphone.modelId,
        productCondition: 'الشاشة مكسورة', customerNotes: 'سقوط بالمياه',
        estimatedCost: 2600, paidAmount: 500, cashAccountId: ctx.accounts.find((a) => Number(a.type) === 1 && Number(a.branchId) === Number(ctx.branches[1].branchId))?.cashAccountId ?? ctx.drawer.cashAccountId,
      }, branch2);
      await http('POST', `/maintenance/tickets/${ticket2.ticketId}/inspect`, {
        engineerId: ctx.staffByUser['yasmshq']?.userId ?? ctx.userId,
        inspectionStatus: 3, checkReport: 'استبدال شاشة وبطارية', actualCost: 2100,
        parts: [
          { itemId: ctx.byCode['TZ-SPR-SCR'].itemId, quantity: 1 },
          { itemId: ctx.byCode['TZ-SPR-BAT'].itemId, quantity: 1 },
        ],
      }, branch2);
      await http('POST', '/quotations', {
        partyId: ctx.customers[1].partyId, validUntil: daysAgo(-14),
        notes: 'عرض سعر تجهيز مكتب — لابتوبات وشاشات',
        lines: ['TZ-LAP-DELL', 'TZ-MON-27', 'TZ-PRN-HP'].map((code) => {
          const item = ctx.byCode[code];
          return { itemId: item.itemId, unitId: item.baseUnitId, quantity: between(1, 3), unitPrice: item.sellPrice, taxPct: item.vatPct };
        }),
      }, ctx);
    },
  },

  {
    key: 'divecenter',
    companyName: 'مركز أعماق الغطس للغوص والرحلات البحرية',
    ownerName: 'كريم فتحي',
    phone: '036228800',
    address: 'الغردقة، المارينا، البحر الأحمر',
    footer: 'أعماق الغطس — آمنة، مرخّصة، ومع مدربين معتمدين',
    branches: [
      { code: 'MAIN', name: 'مركز أعماق الغطس — المارينا', address: 'الغردقة، المارينا', phone: '036228800', city: 'البحر الأحمر' },
    ],
    accounts: [
      { name: 'بنك الإسكندرية — الغردقة', type: 2, bankName: 'بنك الإسكندرية', accountNo: 'EG550000000000001111222333', openingBalance: 220000, branch: 0 },
      { name: 'تسوية بطاقات الحجوزات', type: 3, accountNo: 'DC-CARD-01', openingBalance: 0, branch: 0 },
    ],
    categories: ['معدات الغطس', 'بدلات واكسسوارات', 'دورات تدريبية', 'رحلات وخدمات'],
    items: [
      ['DC-MASK', 'كمامة غطس Mares', 'معدات الغطس', 'PCS', 650, 950, 14],
      ['DC-FINS', 'زعانف غطس احترافية', 'معدات الغطس', 'PCS', 900, 1300, 14],
      ['DC-BCD', 'سترة تعويم BCD', 'معدات الغطس', 'PCS', 2600, 3600, 14],
      ['DC-REG', 'ريجيولاتور تنفس', 'معدات الغطس', 'PCS', 1800, 2600, 14],
      ['DC-TANK', 'اسطوانة غطس 12 لتر', 'معدات الغطس', 'PCS', 700, 950, 14],
      ['DC-COMP', 'ساعة غطس كمبيوتر', 'معدات الغطس', 'PCS', 5200, 7200, 14],
      ['DC-TORCH', 'كشاف غطس LED', 'معدات الغطس', 'PCS', 700, 1050, 14],
      ['DC-SUIT', 'بدلة غطس 5 مم', 'بدلات واكسسوارات', 'PCS', 3200, 4400, 14],
      ['DC-BAG', 'حقيبة حمل معدات', 'بدلات واكسسوارات', 'PCS', 450, 700, 14, { units: [['BOX', 5, 3300]] }],
      ['DC-CRS-OW', 'دورة Open Water Diver', 'دورات تدريبية', 'SVC', 0, 4500, 14, { service: true }],
      ['DC-CRS-ADV', 'دورة Advanced Open Water', 'دورات تدريبية', 'SVC', 0, 6500, 14, { service: true }],
      ['DC-CRS-RESCUE', 'دورة Rescue Diver', 'دورات تدريبية', 'SVC', 0, 8200, 14, { service: true }],
      ['DC-TRIP-REEF', 'رحلة غطس — الشعاب المرجانية', 'رحلات وخدمات', 'SVC', 0, 2200, 14, { service: true }],
      ['DC-TRIP-WRECK', 'رحلة غطس — حطام سفينة', 'رحلات وخدمات', 'SVC', 0, 2900, 14, { service: true }],
      ['DC-RENTAL', 'تأجير معدات كامل — يوم', 'رحلات وخدمات', 'SVC', 0, 900, 14, { service: true }],
      ['DC-PHOTO', 'تصوير تحت الماء — جلسة', 'رحلات وخدمات', 'SVC', 0, 1200, 14, { service: true }],
    ],
    customers: [
      ['نادي الشعاب للغطس', '01222222201', 'الغردقة', 200000],
      ['فندق البحر الأحمر', '01222222202', 'الغردقة', 300000],
      ['شركة رحلات النيل', '01222222203', 'القاهرة', 400000],
      ['محمود السيد', '01111111101', 'الإسكندرية', 60000],
      ['سارة عادل', '01111111102', 'القاهرة', 60000],
      ['مجموعة أصدقاء الغوص', '01111111103', 'المنصورة', 120000],
      ['د. عمر الشريف', '01111111104', 'القاهرة', 80000],
      ['مكتب سياحة الغردقة', '01111111105', 'الغردقة', 250000],
    ],
    suppliers: [
      ['مورّد معدات الغطس — Mares مصر', '01233333301', 'القاهرة', 500000],
      ['مصنع البدلات المطاطية', '01233333302', 'الإسكندرية', 350000],
    ],
    staff: [
      { userName: 'monitor1', fullName: 'محمد عادل', jobTitle: 'مدرب غطس', role: 'مندوب مبيعات', dept: 'الدورات', branch: 0, rep: true },
      { userName: 'reception1', fullName: 'نور الدين', jobTitle: 'كاشير الحجوزات', role: 'كاشير', dept: 'الحجوزات', branch: 0, cashier: true },
    ],
    async extra(ctx) {
      const { http, between, daysAgo } = ctx;
      await http('POST', '/quotations', {
        partyId: ctx.customers[0].partyId, validUntil: daysAgo(-21),
        notes: 'عرض سعر دورة تدريبية لنادي الشعاب — 8 أفراد',
        lines: ['DC-CRS-OW', 'DC-CRS-ADV', 'DC-RENTAL'].map((code) => {
          const item = ctx.byCode[code];
          return { itemId: item.itemId, unitId: item.baseUnitId, quantity: between(2, 6), unitPrice: item.sellPrice, taxPct: item.vatPct };
        }),
      }, ctx);
    },
  },

  {
    key: 'oasis-hotel',
    companyName: 'فندق الواحة للإقامة والفعاليات',
    ownerName: 'مدحت أبو العينين',
    phone: '0225551100',
    address: 'التجمع الخامس، شارع التسعين، القاهرة',
    footer: 'فندق الواحة — إقامة مريحة وخدمة على مدار الساعة',
    branches: [
      { code: 'MAIN', name: 'فندق الواحة — التجمع الخامس', address: 'التجمع الخامس، شارع التسعين', phone: '0225551100', city: 'القاهرة' },
      { code: 'OH2', name: 'فندق الواحة — الساحل الشمالي', address: 'الساحل الشمالي، كيلو 21', phone: '046449900', city: 'مطروح' },
    ],
    accounts: [
      { name: 'البنك الأهلي — الفندق', type: 2, bankName: 'البنك الأهلي المصري', accountNo: 'EG190000000000001234567890', openingBalance: 500000, branch: 0 },
      { name: 'تسوية حجوزات Booking', type: 3, accountNo: 'OH-BOOKING-01', openingBalance: 0, branch: 0 },
      { name: 'خزينة استقبال الساحل', type: 1, openingBalance: 25000, branch: 1 },
      { name: 'بنك القاهرة — الساحل', type: 2, bankName: 'بنك القاهرة', accountNo: 'EG010000000000009900000001', openingBalance: 180000, branch: 1 },
    ],
    categories: ['الغرف والإقامة', 'المطاعم والمشروبات', 'الخدمات', 'الفعاليات والمؤتمرات', 'مستلزمات التشغيل'],
    items: [
      ['OH-ROOM-SGL', 'غرفة مفردة — ليلة', 'الغرف والإقامة', 'SVC', 0, 950, 14, { service: true }],
      ['OH-ROOM-DBL', 'غرفة مزدوجة — ليلة', 'الغرف والإقامة', 'SVC', 0, 1350, 14, { service: true }],
      ['OH-SUITE', 'جناح خاص — ليلة', 'الغرف والإقامة', 'SVC', 0, 2600, 14, { service: true }],
      ['OH-BREAKFAST', 'إفطار بوفيه — فرد', 'المطاعم والمشروبات', 'SVC', 0, 220, 14, { service: true }],
      ['OH-LUNCH', 'غداء — طبق', 'المطاعم والمشروبات', 'SVC', 0, 280, 14, { service: true }],
      ['OH-DINNER', 'عشاء — طبق', 'المطاعم والمشروبات', 'SVC', 0, 320, 14, { service: true }],
      ['OH-ROOM-SVC', 'خدمة الغرف — وجبة', 'المطاعم والمشروبات', 'SVC', 0, 180, 14, { service: true }],
      ['OH-LAUNDRY', 'غسيل الملابس — قطعة', 'الخدمات', 'SVC', 0, 35, 14, { service: true }],
      ['OH-SPA', 'جلسة سبا — 60 دقيقة', 'الخدمات', 'SVC', 0, 450, 14, { service: true }],
      ['OH-PARKING', 'موقف سيارات — ليلة', 'الخدمات', 'SVC', 0, 80, 14, { service: true }],
      ['OH-MEETING', 'قاعة اجتماعات — ساعة', 'الفعاليات والمؤتمرات', 'SVC', 0, 600, 14, { service: true }],
      ['OH-BANQUET', 'قاعة أفراح — حفل', 'الفعاليات والمؤتمرات', 'SVC', 0, 18000, 14, { service: true }],
      ['OH-TOWEL', 'مناشف فندقية', 'مستلزمات التشغيل', 'PCS', 45, 80, 14],
      ['OH-AMENITIES', 'مستلزمات الغرفة — طقم', 'مستلزمات التشغيل', 'PCS', 25, 55, 14],
      ['OH-WATER', 'مياه معدنية — عبوة', 'مستلزمات التشغيل', 'PCS', 8, 15, 14, { units: [['BOX', 12, 170]] }],
    ],
    customers: [
      ['شركة المؤتمرات الدولية', '01244444401', 'القاهرة', 800000],
      ['مجموعة بولي تكنولوجي', '01244444402', 'القاهرة', 500000],
      ['حجوزات Booking.com', '01244444403', 'أونلاين', 600000],
      ['عائلة الشريف', '01122222201', 'الجيزة', 100000],
      ['د. منى عبد الرحمن', '01122222202', 'القاهرة', 80000],
      ['شركة سياحة الريفييرا', '01122222203', 'الإسكندرية', 300000],
      ['مكتب محاماة النيل', '01122222204', 'القاهرة', 200000],
      ['نادي رجال الأعمال', '01122222205', 'القاهرة', 400000],
    ],
    suppliers: [
      ['مورّد تجهيزات الفنادق — HoReCa', '01255555501', 'القاهرة', 600000],
      ['موزع المواد الغذائية — النيل', '01255555502', 'القاهرة', 400000],
      ['مصنع المنسوجات — النيل', '01255555503', 'الإسكندرية', 300000],
    ],
    staff: [
      { userName: 'reception', fullName: 'سارة محمود', jobTitle: 'موظفة استقبال', role: 'كاشير', dept: 'الاستقبال', branch: 0, cashier: true },
      { userName: 'housekeeping', fullName: 'فاطمة علي', jobTitle: 'مشرفة غرف', role: 'مندوب مبيعات', dept: 'الغرف', branch: 0, rep: true },
      { userName: 'accountant', fullName: 'ممدوح سالم', jobTitle: 'محاسب', role: 'محاسب', dept: 'المالية', branch: 0 },
      { userName: 'reception2', fullName: 'أحمد فؤاد', jobTitle: 'كاشير الساحل', role: 'كاشير', dept: 'الاستقبال', branch: 1, cashier: true },
    ],
    async extra(ctx) {
      const { http, between, round2, daysAgo } = ctx;
      await http('POST', '/quotations', {
        partyId: ctx.customers[0].partyId, validUntil: daysAgo(-30),
        notes: 'عرض سعر مؤتمر سنوي — 3 أيام و120 مشارك',
        lines: ['OH-MEETING', 'OH-ROOM-DBL', 'OH-BREAKFAST', 'OH-LUNCH'].map((code) => {
          const item = ctx.byCode[code];
          return { itemId: item.itemId, unitId: item.baseUnitId, quantity: between(10, 40), unitPrice: item.sellPrice, taxPct: item.vatPct };
        }),
      }, ctx);
      const banquet = ctx.byCode['OH-BANQUET'];
      const room = ctx.byCode['OH-ROOM-DBL'];
      await http('POST', '/sales/invoices', {
        invoiceType: 1, branchId: ctx.branches[0].branchId, warehouseId: ctx.warehouses[0].warehouseId,
        partyId: ctx.customers[7].partyId, paymentType: 3, cashAccountId: ctx.bank.cashAccountId,
        paidAmount: round2(18000 * 1.14 * 0.5), invoiceDate: daysAgo(6),
        payments: [{ method: 1, amount: round2(18000 * 1.14 * 0.5), cashAccountId: ctx.drawer.cashAccountId }],
        lines: [
          { itemId: banquet.itemId, unitId: banquet.baseUnitId, quantity: 1, unitPrice: 18000, discountPct: 0, taxPct: 14 },
          { itemId: room.itemId, unitId: room.baseUnitId, quantity: 20, unitPrice: 1350, discountPct: 5, taxPct: 14 },
        ],
        notes: 'حفل زفاف — قاعة الأفراح',
      }, ctx);
    },
  },

  {
    key: 'white-cafe',
    companyName: 'مقهى وايت كافيه',
    ownerName: 'رشاد حلمي',
    phone: '0224567890',
    address: 'وسط البلد، شارع طلعت حرب، القاهرة',
    footer: 'وايت كافيه — قهوة مختصة وحلويات طازجة يومياً',
    branches: [
      { code: 'MAIN', name: 'وايت كافيه — وسط البلد', address: 'شارع طلعت حرب', phone: '0224567890', city: 'القاهرة' },
      { code: 'WC2', name: 'وايت كافيه — المعادي', address: 'المعادي، شارع 9', phone: '0223801234', city: 'القاهرة' },
    ],
    accounts: [
      { name: 'بنك CIB — وسط البلد', type: 2, bankName: 'البنك التجاري الدولي', accountNo: 'EG120000000000005555444333', openingBalance: 90000, branch: 0 },
      { name: 'تسوية البطاقات — وايت', type: 3, accountNo: 'WC-CARD-01', openingBalance: 0, branch: 0 },
      { name: 'خزينة المعادي', type: 1, openingBalance: 6000, branch: 1 },
    ],
    categories: ['القهوة والمشروبات الساخنة', 'المشروبات الباردة', 'الحلويات والمخبوزات', 'الوجبات الخفيفة', 'المواد الخام'],
    items: [
      ['WC-ESP', 'إسبريسو', 'القهوة والمشروبات الساخنة', 'SVC', 0, 45, 14, { service: true }],
      ['WC-CAP', 'كابتشينو', 'القهوة والمشروبات الساخنة', 'SVC', 0, 60, 14, { service: true }],
      ['WC-LATTE', 'لاتيه بالحليب', 'القهوة والمشروبات الساخنة', 'SVC', 0, 65, 14, { service: true }],
      ['WC-TEA', 'شاي إنجليزي', 'القهوة والمشروبات الساخنة', 'SVC', 0, 35, 14, { service: true }],
      ['WC-MOJITO', 'موجيتو', 'المشروبات الباردة', 'SVC', 0, 75, 14, { service: true }],
      ['WC-FRAPPE', 'فرابيه كافيه', 'المشروبات الباردة', 'SVC', 0, 80, 14, { service: true }],
      ['WC-JUICE', 'عصير برتقال طازج', 'المشروبات الباردة', 'SVC', 0, 55, 14, { service: true }],
      ['WC-CAKE', 'كيك اسفنجي بالفراولة', 'الحلويات والمخبوزات', 'PCS', 85, 140, 14],
      ['WC-CROISSANT', 'كرواسون بالزبدة', 'الحلويات والمخبوزات', 'PCS', 25, 45, 14],
      ['WC-BROWNIE', 'براوني بالشوكولاتة', 'الحلويات والمخبوزات', 'PCS', 45, 75, 14],
      ['WC-SANDWICH', 'ساندويتش تونة', 'الوجبات الخفيفة', 'PCS', 55, 90, 14],
      ['WC-BEANS', 'حبوب بن محمصة — كجم', 'المواد الخام', 'KG', 220, 320, 14],
      ['WC-MILK', 'حليب كامل الدسم — لتر', 'المواد الخام', 'LTR', 60, 85, 14],
      ['WC-CUPS', 'أكواب ورقية — عبوة', 'المواد الخام', 'PKT', 12, 22, 14, { units: [['BOX', 20, 400]] }],
    ],
    customers: [
      ['مكتب المدى للاستشارات', '01255555501', 'وسط البلد', 80000],
      ['شركة الإبداع للتسويق', '01255555502', 'المعادي', 120000],
      ['مقهى النيل — عميل جملة', '01255555503', 'الجيزة', 150000],
      ['د. سلمى خالد', '01133333301', 'القاهرة', 30000],
      ['أحمد نبيل', '01133333302', 'القاهرة', 20000],
      ['فريق المختبر — جامعة القاهرة', '01133333303', 'الجيزة', 60000],
      ['مصمم/مريم', '01133333304', 'القاهرة', 25000],
      ['نادي الكتاب', '01133333305', 'وسط البلد', 40000],
    ],
    suppliers: [
      ['محمّصة البن — القاهرة', '01266666601', 'القاهرة', 300000],
      ['موزع الألبان — جهينة', '01266666602', 'القاهرة', 250000],
      ['مصنع الحلويات — السيدة', '01266666603', 'القاهرة', 200000],
    ],
    staff: [
      { userName: 'barista1', fullName: 'رشاد عبد الحميد', jobTitle: 'باريستا وكاشير', role: 'كاشير', dept: 'الصالة', branch: 0, cashier: true },
      { userName: 'barista2', fullName: 'مريم سعد', jobTitle: 'باريستا', role: 'كاشير', dept: 'الصالة', branch: 1, cashier: true },
    ],
    async extra(ctx) {
      const { http } = ctx;
      await http('PUT', '/pos/settings', {
        serviceChargeMode: 3, serviceChargePct: 5, serviceChargePerGuest: 0,
        serviceChargeMinimum: 0, kitchenColumns: [1, 2],
      }, ctx);
      for (const branch of ctx.branches) {
        const names = branch.code === 'MAIN' ? ['T1', 'T2', 'T3', 'T4'] : ['M1', 'M2'];
        for (const name of names) {
          await http('POST', '/pos/tables', { name, tableType: 1, capacity: 4, isActive: true },
            { ...ctx, branchId: branch.branchId });
        }
      }
      await http('POST', '/pos/note-templates', { name: 'بدون سكر', isActive: true }, ctx).catch(() => undefined);
      const tables = await http('GET', '/pos/tables', null, ctx);
      if (tables[0]) {
        await http('POST', '/pos/table-orders', {
          tableId: tables[0].tableId, guestCount: 3,
          lines: [
            { itemId: ctx.byCode['WC-CAP'].itemId, unitId: ctx.byCode['WC-CAP'].baseUnitId, quantity: 3, unitPrice: 60, taxPct: 14 },
            { itemId: ctx.byCode['WC-CAKE'].itemId, unitId: ctx.byCode['WC-CAKE'].baseUnitId, quantity: 2, unitPrice: 140, taxPct: 14 },
          ],
          notes: 'طلب صالة — ضيوف الدور الثاني',
        }, ctx);
      }
    },
  },
];
