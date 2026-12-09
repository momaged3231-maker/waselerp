/* Demo profile data — restaurant, grocery, barber, furniture showroom. */
/* eslint-disable no-console */

module.exports = [
  {
    key: 'family-restaurant',
    companyName: 'مطعم بيت الضيافة للمشاوي والوجبات',
    ownerName: 'جمال عبد السلام',
    phone: '0227012345',
    address: 'المعادي، شارع 9، القاهرة',
    footer: 'بيت الضيافة — مشاوي على الفحم وخدمة توصيل سريعة',
    branches: [
      { code: 'MAIN', name: 'مطعم بيت الضيافة — المعادي', address: 'المعادي، شارع 9', phone: '0227012345', city: 'القاهرة' },
    ],
    accounts: [
      { name: 'البنك الأهلي — المطعم', type: 2, bankName: 'البنك الأهلي المصري', accountNo: 'EG190000000000007777888999', openingBalance: 120000, branch: 0 },
      { name: 'تسوية تطبيقات التوصيل', type: 3, accountNo: 'FR-DELIVERY-01', openingBalance: 0, branch: 0 },
    ],
    categories: ['المشاوي', 'الوجبات الرئيسية', 'المقبلات', 'المشروبات', 'الحلويات', 'المواد الخام'],
    items: [
      ['FR-MIX-GRILL', 'مشاوي مشكلة — فردي', 'المشاوي', 'SVC', 0, 320, 14, { service: true }],
      ['FR-SHISH', 'شيش طازج', 'المشاوي', 'SVC', 0, 280, 14, { service: true }],
      ['FR-KOSHARY', 'كشري مصري', 'الوجبات الرئيسية', 'SVC', 0, 70, 14, { service: true }],
      ['FR-MAQLUBA', 'مقلوبة لحمة', 'الوجبات الرئيسية', 'SVC', 0, 290, 14, { service: true }],
      ['FR-FISH', 'سمك مشوي', 'الوجبات الرئيسية', 'SVC', 0, 380, 14, { service: true }],
      ['FR-HUMMUS', 'حمص بالطحينة', 'المقبلات', 'SVC', 0, 90, 14, { service: true }],
      ['FR-FATTOUSH', 'فتوش', 'المقبلات', 'SVC', 0, 85, 14, { service: true }],
      ['FR-JUICE', 'عصير برتقال طازج', 'المشروبات', 'SVC', 0, 45, 14, { service: true }],
      ['FR-WATER', 'مياه معدنية', 'المشروبات', 'SVC', 0, 20, 14, { service: true }],
      ['FR-UMALYA', 'أم علي', 'الحلويات', 'SVC', 0, 60, 14, { service: true }],
      ['FR-LAMB', 'ريش غنم — كجم', 'المواد الخام', 'KG', 320, 420, 14],
      ['FR-CHICKEN', 'دجاج طازج — كجم', 'المواد الخام', 'KG', 95, 130, 14],
      ['FR-POTATO', 'بطاطس — كجم', 'المواد الخام', 'KG', 18, 25, 14],
      ['FR-RICE', 'أرز — كجم', 'المواد الخام', 'KG', 26, 34, 14],
      ['FR-OIL', 'زيت — لتر', 'المواد الخام', 'LTR', 85, 110, 14],
    ],
    customers: [
      ['شركة النيل للمقاولات', '01277777701', 'المعادي', 300000],
      ['مكتب الأهرام للمحاسبة', '01277777702', 'المعادي', 200000],
      ['مستشفى المعادي', '01277777703', 'المعادي', 400000],
      ['عائلة أبو العينين', '01144444401', 'القاهرة', 80000],
      ['د. هشام رشاد', '01144444402', 'القاهرة', 60000],
      ['مجموعة موظفي بنك القاهرة', '01144444403', 'القاهرة', 150000],
      ['مسجد النور — إفطار جماعي', '01144444404', 'المعادي', 100000],
      ['تطبيق التوصيل — طلبات', '01144444405', 'أونلاين', 200000],
    ],
    suppliers: [
      ['موزع اللحوم — القاهرة', '01288888801', 'القاهرة', 400000],
      ['موزع الخضار والفواكه', '01288888802', 'الجيزة', 250000],
      ['مصنع الأرز والزيت', '01288888803', 'الإسكندرية', 300000],
    ],
    staff: [
      { userName: 'fr-cashier', fullName: 'محمود فتحي', jobTitle: 'كاشير', role: 'كاشير', dept: 'الصالة', branch: 0, cashier: true },
      { userName: 'fr-captain', fullName: 'سيد أحمد', jobTitle: 'كابتن صالة', role: 'مندوب مبيعات', dept: 'الصالة', branch: 0, rep: true },
    ],
    async extra(ctx) {
      const { http, between, daysAgo } = ctx;
      await http('PUT', '/pos/settings', {
        serviceChargeMode: 1, serviceChargePerGuest: 10, serviceChargeMinimum: 0,
        serviceChargePct: 0, kitchenColumns: [1, 2, 3],
      }, ctx);
      for (const name of ['T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'V1', 'V2']) {
        await http('POST', '/pos/tables', {
          name, tableType: name.startsWith('V') ? 2 : 1,
          capacity: name.startsWith('V') ? 8 : 4, isActive: true,
        }, ctx);
      }
      for (const name of ['بدون بصل', 'حار', 'بدون حمص']) {
        await http('POST', '/pos/note-templates', { name, isActive: true }, ctx).catch(() => undefined);
      }
      const tables = await http('GET', '/pos/tables', null, ctx);
      for (let i = 0; i < Math.min(3, tables.length); i += 1) {
        await http('POST', '/pos/table-orders', {
          tableId: tables[i].tableId, guestCount: between(2, 6),
          lines: [
            { itemId: ctx.byCode['FR-MIX-GRILL'].itemId, unitId: ctx.byCode['FR-MIX-GRILL'].baseUnitId, quantity: between(1, 4), unitPrice: 320, taxPct: 14 },
            { itemId: ctx.byCode['FR-HUMMUS'].itemId, unitId: ctx.byCode['FR-HUMMUS'].baseUnitId, quantity: between(1, 3), unitPrice: 90, taxPct: 14 },
            { itemId: ctx.byCode['FR-JUICE'].itemId, unitId: ctx.byCode['FR-JUICE'].baseUnitId, quantity: between(1, 4), unitPrice: 45, taxPct: 14 },
          ],
          notes: i === 0 ? 'بدون بصل' : undefined,
        }, ctx);
      }
      await http('POST', '/sales/invoices', {
        invoiceType: 1, branchId: ctx.branches[0].branchId,
        warehouseId: ctx.warehouses[0].warehouseId, partyId: ctx.customers[7].partyId,
        paymentType: 3, cashAccountId: ctx.drawer.cashAccountId,
        paidAmount: 780, orderType: 2,
        deliveryAddress: 'المعادي، شارع 9 — عمارة 12', deliveryFee: 15,
        driverName: 'عمر رمضان', driverPhone: '01007778899',
        invoiceDate: daysAgo(2),
        lines: [
          { itemId: ctx.byCode['FR-MIX-GRILL'].itemId, unitId: ctx.byCode['FR-MIX-GRILL'].baseUnitId, quantity: 2, unitPrice: 320, discountPct: 0, taxPct: 14 },
          { itemId: ctx.byCode['FR-KOSHARY'].itemId, unitId: ctx.byCode['FR-KOSHARY'].baseUnitId, quantity: 2, unitPrice: 70, discountPct: 0, taxPct: 14 },
        ],
        notes: 'طلب توصيل — تطبيق التوصيل',
      }, ctx);
    },
  },

  {
    key: 'al-amana-market',
    companyName: 'بقالة الأمانة للسلع الغذائية',
    ownerName: 'سيد الأمانة',
    phone: '0225874321',
    address: 'شارع الجمهورية، القاهرة',
    footer: 'الأمانة — مواد غذائية طازجة وأسعار يومية',
    branches: [
      { code: 'MAIN', name: 'بقالة الأمانة — شارع الجمهورية', address: 'شارع الجمهورية', phone: '0225874321', city: 'القاهرة' },
    ],
    accounts: [
      { name: 'بنك مصر — الأمانة', type: 2, bankName: 'بنك مصر', accountNo: 'EG170000000000003333222111', openingBalance: 130000, branch: 0 },
      { name: 'محفظة Vodafone Cash', type: 4, openingBalance: 5000, branch: 0 },
    ],
    categories: ['مواد غذائية', 'ألبان وأجبان', 'مشروبات', 'منظفات', 'عناية شخصية', 'مخبوزات وسناكس'],
    items: [
      ['AM-RICE', 'أرز مصري — كجم', 'مواد غذائية', 'KG', 26, 34, 14, { units: [['BOX', 10, 325]] }],
      ['AM-SUGAR', 'سكر أبيض — كجم', 'مواد غذائية', 'KG', 24, 30, 14, { units: [['BOX', 10, 290]] }],
      ['AM-OIL', 'زيت عافية — لتر', 'مواد غذائية', 'LTR', 82, 105, 14, { units: [['BOX', 6, 615]] }],
      ['AM-MAC', 'مكرونة اسباجتي — عبوة', 'مواد غذائية', 'PKT', 17, 24, 14, { units: [['BOX', 24, 550]] }],
      ['AM-LENTIL', 'عدس أصفر — كجم', 'مواد غذائية', 'KG', 38, 50, 14, { units: [['BOX', 10, 480]] }],
      ['AM-TEA', 'شاي ليبتون 100 كيس', 'مواد غذائية', 'PKT', 58, 80, 14, { units: [['BOX', 6, 465]] }],
      ['AM-COFFEE', 'قهوة نسكافيه — عبوة', 'مواد غذائية', 'PKT', 70, 95, 14],
      ['AM-MILK', 'حليب جهينة — لتر', 'ألبان وأجبان', 'LTR', 45, 60, 14, { units: [['BOX', 12, 690]] }],
      ['AM-EGGS', 'بيض طازج — كرتونة', 'ألبان وأجبان', 'BOX', 95, 125, 14],
      ['AM-CHEESE', 'جبنة بيضاء — كجم', 'ألبان وأجبان', 'KG', 70, 95, 14],
      ['AM-BUTTER', 'زبدة — عبوة', 'ألبان وأجبان', 'PCS', 55, 75, 14],
      ['AM-JUICE', 'عصير برتقال — لتر', 'مشروبات', 'LTR', 22, 32, 14, { units: [['BOX', 6, 180]] }],
      ['AM-WATER', 'مياه معدنية — لتر', 'مشروبات', 'LTR', 8, 12, 14, { units: [['BOX', 12, 135]] }],
      ['AM-SODA', 'مشروب غازي — عبوة', 'مشروبات', 'PKT', 12, 18, 14, { units: [['BOX', 24, 415]] }],
      ['AM-DETERGENT', 'مسحوق غسيل — عبوة', 'منظفات', 'PCS', 95, 130, 14, { units: [['BOX', 6, 745]] }],
      ['AM-SOAP', 'صابون — قطعة', 'منظفات', 'PCS', 18, 28, 14, { units: [['BOX', 12, 320]] }],
      ['AM-DISH', 'سائل صحون — لتر', 'منظفات', 'LTR', 35, 50, 14],
      ['AM-SHAMPOO', 'شامبو — عبوة', 'عناية شخصية', 'PCS', 60, 85, 14],
      ['AM-TOOTHPASTE', 'معجون أسنان', 'عناية شخصية', 'PCS', 35, 52, 14],
      ['AM-BREAD', 'خبز — عبوة', 'مخبوزات وسناكس', 'PKT', 12, 18, 14],
      ['AM-CHIPS', 'شيبس — عبوة', 'مخبوزات وسناكس', 'PCS', 12, 18, 14, { units: [['BOX', 20, 345]] }],
      ['AM-BISCUIT', 'بسكويت — عبوة', 'مخبوزات وسناكس', 'PKT', 20, 30, 14],
      ['AM-CANDY', 'حلوى — عبوة', 'مخبوزات وسناكس', 'PKT', 10, 16, 14],
    ],
    customers: [
      ['مطعم كشري المصري', '01299999901', 'القاهرة', 80000],
      ['مقهى وايت كافيه', '01299999902', 'القاهرة', 60000],
      ['مستشفى النور', '01299999903', 'القاهرة', 200000],
      ['مدرسة الأمل', '01299999904', 'القاهرة', 100000],
      ['عائلة الشريف', '01155555501', 'القاهرة', 30000],
      ['سيد أحمد', '01155555502', 'القاهرة', 20000],
      ['محل الحلويات النيل', '01155555503', 'القاهرة', 70000],
      ['جمعية رعاية الأيتام', '01155555504', 'القاهرة', 120000],
    ],
    suppliers: [
      ['موزع الجملة — سوق العتبة', '01377777701', 'القاهرة', 500000],
      ['مصنع الأرز والزيت — الدلتا', '01377777702', 'المنصورة', 400000],
      ['موزع الألبان — جهينة', '01377777703', 'القاهرة', 350000],
      ['مصنع المنظفات — النيل', '01377777704', 'الإسكندرية', 250000],
    ],
    staff: [
      { userName: 'am-cashier', fullName: 'أحمد سيد', jobTitle: 'كاشير', role: 'كاشير', dept: 'المبيعات', branch: 0, cashier: true },
      { userName: 'am-stock', fullName: 'محمود علي', jobTitle: 'أمين مخزن', role: 'أمين مخزن', dept: 'المخزن', branch: 0 },
    ],
    async extra(ctx) {
      const { http, between, daysAgo, round2 } = ctx;
      const wholesale = await http('POST', '/pricing/lists', {
        name: 'أسعار الجملة — أصحاب المطاعم والكافيهات',
        code: 'AM-WHOLESALE', listType: 2, priority: 30, discountPct: 8,
      }, ctx);
      await http('POST', `/pricing/lists/${wholesale.priceListId}/lines`, {
        lines: ctx.created.slice(0, 15).map((item) => ({
          itemId: item.itemId, unitId: item.baseUnitId, price: round2(item.sellPrice * 0.92),
        })),
      }, ctx);
      const order = await http('POST', '/orders', {
        orderType: 1, partyId: ctx.customers[0].partyId, warehouseId: ctx.warehouses[0].warehouseId,
        expectedDate: daysAgo(-5), notes: 'طلبية مطعم كشري — جملة',
        lines: ['AM-RICE', 'AM-OIL', 'AM-LENTIL'].map((code) => {
          const item = ctx.byCode[code];
          return { itemId: item.itemId, unitId: item.baseUnitId, quantity: between(5, 15), unitPrice: item.sellPrice, taxPct: item.vatPct };
        }),
      }, ctx);
      await http('POST', `/orders/${order.orderId}/status`, { status: 2 }, ctx);
    },
  },

  {
    key: 'barber',
    companyName: 'حلاق الأناقة للعناية بالشعر',
    ownerName: 'فادي جورج',
    phone: '0227399999',
    address: 'وسط البلد، شارع قصر العيني، القاهرة',
    footer: 'الأناقة — قصّات عصرية وفريق متخصص',
    branches: [
      { code: 'MAIN', name: 'حلاق الأناقة — وسط البلد', address: 'شارع قصر العيني', phone: '0227399999', city: 'القاهرة' },
    ],
    accounts: [
      { name: 'بنك مصر — الأناقة', type: 2, bankName: 'بنك مصر', accountNo: 'EG170000000000006666555444', openingBalance: 70000, branch: 0 },
    ],
    categories: ['خدمات الحلاقة', 'العناية والباقة', 'منتجات للبيع'],
    items: [
      ['BR-HAIR', 'قص شعر — رجالي', 'خدمات الحلاقة', 'SVC', 0, 120, 14, { service: true }],
      ['BR-BEARD', 'حلاقة ذقن', 'خدمات الحلاقة', 'SVC', 0, 80, 14, { service: true }],
      ['BR-KIDS', 'قص شعر أطفال', 'خدمات الحلاقة', 'SVC', 0, 90, 14, { service: true }],
      ['BR-WASH', 'غسيل شعر ومرطبة', 'خدمات الحلاقة', 'SVC', 0, 60, 14, { service: true }],
      ['BR-COLOR', 'صبغة شعر', 'خدمات الحلاقة', 'SVC', 0, 350, 14, { service: true }],
      ['BR-MASSAGE', 'جلسة تدليك فروة الرأس', 'خدمات الحلاقة', 'SVC', 0, 100, 14, { service: true }],
      ['BR-COMBO', 'باقة العناية الكاملة', 'العناية والباقة', 'SVC', 0, 300, 14, { service: true }],
      ['BR-GROOM', 'باقة العروس/العريس', 'العناية والباقة', 'SVC', 0, 850, 14, { service: true }],
      ['BR-SHAMPOO', 'شامبو للبيع', 'منتجات للبيع', 'PCS', 75, 110, 14],
      ['BR-POMADE', 'بوماد تثبيت الشعر', 'منتجات للبيع', 'PCS', 95, 140, 14],
      ['BR-AFTERSHAVE', 'بعد الحلاقة', 'منتجات للبيع', 'PCS', 65, 95, 14],
    ],
    customers: [
      ['د. عمرو الشريف', '01166666601', 'القاهرة', 50000],
      ['مهندس/كريم فتحي', '01166666602', 'القاهرة', 60000],
      ['شركة الأفق للاستشارات', '01166666603', 'القاهرة', 150000],
      ['نادي اللياقة', '01166666604', 'القاهرة', 100000],
      ['أحمد ناصر', '01166666605', 'القاهرة', 30000],
      ['خالد سامي', '01166666606', 'الجيزة', 30000],
      ['محمود فؤاد', '01166666607', 'القاهرة', 25000],
      ['مكتب المحاماة النيل', '01166666608', 'القاهرة', 120000],
      ['يوسف رشاد', '01166666609', 'القاهرة', 20000],
      ['سامح إبراهيم', '01166666610', 'القاهرة', 20000],
    ],
    suppliers: [
      ['موزع مستحضرات العناية', '01366666601', 'القاهرة', 200000],
      ['مصنع الشامبو — النيل', '01366666602', 'القاهرة', 150000],
    ],
    staff: [
      { userName: 'barber1', fullName: 'فادي جورج', jobTitle: 'حلاق وكاشير', role: 'كاشير', dept: 'الخدمات', branch: 0, cashier: true },
      { userName: 'barber2', fullName: 'إسماعيل حسن', jobTitle: 'حلاق', role: 'كاشير', dept: 'الخدمات', branch: 0, cashier: true },
      { userName: 'barber3', fullName: 'مصطفى ممدوح', jobTitle: 'حلاق مبتدئ', role: 'كاشير', dept: 'الخدمات', branch: 0, cashier: true },
    ],
    async extra(ctx) {
      const { http } = ctx;
      await http('POST', '/accounting/vouchers', {
        voucherType: 1, partyId: ctx.customers[2].partyId,
        cashAccountId: ctx.bank.cashAccountId, amount: 900, paymentMethod: 3,
        description: 'تحصيل مسبق — باقة عناية لشركة الأفق',
      }, ctx).catch(() => undefined);
    },
  },

  {
    key: 'golden-wood',
    companyName: 'معرض الخشب الذهبي للأثاث',
    ownerName: 'نبيل عبد الغني',
    phone: '0223571111',
    address: 'القاهرة الجديدة، التجمع الخامس',
    footer: 'الخشب الذهبي — أثاث مصنوع بعناية وضمان 5 سنوات',
    branches: [
      { code: 'MAIN', name: 'معرض الخشب الذهبي — التجمع', address: 'التجمع الخامس، شارع التسعين', phone: '0223571111', city: 'القاهرة' },
      { code: 'GW2', name: 'مخزن الخشب الذهبي — مدينة نصر', address: 'مدينة نصر، المنطقة الصناعية', phone: '0222572222', city: 'القاهرة' },
    ],
    accounts: [
      { name: 'البنك الأهلي — المعرض', type: 2, bankName: 'البنك الأهلي المصري', accountNo: 'EG190000000000008888777666', openingBalance: 450000, branch: 0 },
      { name: 'تسوية البطاقات — الأثاث', type: 3, accountNo: 'GW-CARD-01', openingBalance: 0, branch: 0 },
      { name: 'خزينة مخزن مدينة نصر', type: 1, openingBalance: 12000, branch: 1 },
      { name: 'بنك مصر — المخزن', type: 2, bankName: 'بنك مصر', accountNo: 'EG170000000000004444333222', openingBalance: 200000, branch: 1 },
    ],
    categories: ['كنب وكراسي', 'طاولات', 'غرف نوم', 'إضاءة', 'مفروشات', 'مجموعات جاهزة'],
    items: [
      ['GW-SOFA-3', 'كنب 3 مقاعد — قماش تركي', 'كنب وكراسي', 'PCS', 12500, 15900, 14],
      ['GW-SOFA-1', 'كرسي بذراعين — قماش', 'كنب وكراسي', 'PCS', 4800, 6300, 14],
      ['GW-OFFICE-CHR', 'كرسي مكتبي مريح', 'كنب وكراسي', 'PCS', 3200, 4300, 14, { branch: 1 }],
      ['GW-TBL-DIN', 'طاولة سفرة — 6 أشخاص', 'طاولات', 'PCS', 6200, 7900, 14],
      ['GW-TBL-COF', 'طاولة قهوة — خشب طبيعي', 'طاولات', 'PCS', 1900, 2600, 14],
      ['GW-BED-160', 'سرير 160×200 — خشب', 'غرف نوم', 'PCS', 9800, 12500, 14],
      ['GW-WARDROBE', 'دولاب 4 أبواب', 'غرف نوم', 'PCS', 7400, 9600, 14],
      ['GW-MATTRESS', 'مرتبة إسفنجية 160×200', 'غرف نوم', 'PCS', 3500, 4600, 14, { branch: 1 }],
      ['GW-LAMP', 'أباجورة أرضية', 'إضاءة', 'PCS', 1450, 2100, 14],
      ['GW-CURTAIN', 'ستائر — طقم غرفة', 'مفروشات', 'PCS', 1800, 2500, 14],
      ['GW-RUG', 'سجادة صلاة/زينة', 'مفروشات', 'PCS', 2200, 3100, 14],
      ['GW-SET-7', 'طقم كنب 7 قطع — جاهز', 'مجموعات جاهزة', 'PCS', 16000, 22500, 14, { grouped: ['GW-SOFA-3', 'GW-SOFA-1', 'GW-TBL-COF', 'GW-LAMP'] }],
      ['GW-BEDROOM-SET', 'غرفة نوم كاملة — طقم', 'مجموعات جاهزة', 'PCS', 18000, 24900, 14, { grouped: ['GW-BED-160', 'GW-WARDROBE', 'GW-MATTRESS'] }],
    ],
    customers: [
      ['فندق الواحة — التجمع', '01288888801', 'التجمع الخامس', 900000],
      ['شركة العقارات الذهبية', '01288888802', 'القاهرة', 1200000],
      ['مكتب المهندسين للاستشارات', '01288888803', 'القاهرة', 500000],
      ['د. سامح عبد العزيز', '01177777701', 'القاهرة', 200000],
      ['عائلة البدر', '01177777702', 'الجيزة', 150000],
      ['مطعم بيت الضيافة', '01177777703', 'المعادي', 250000],
      ['شركة ديكور المنزل', '01177777704', 'القاهرة', 600000],
      ['مهندس/أحمد سالم', '01177777705', 'القاهرة', 180000],
    ],
    suppliers: [
      ['مصنع الأثاث — دمياط', '01388888801', 'دمياط', 900000],
      ['موزع الأخشاب — النيل', '01388888802', 'القاهرة', 700000],
      ['مصنع المفروشات — الشرقية', '01388888803', 'الشرقية', 500000],
    ],
    staff: [
      { userName: 'gw-seller', fullName: 'أحمد ناصر', jobTitle: 'بائع معرض', role: 'مندوب مبيعات', dept: 'المبيعات', branch: 0, rep: true },
      { userName: 'gw-cashier', fullName: 'نغم محمود', jobTitle: 'كاشير', role: 'كاشير', dept: 'المبيعات', branch: 0, cashier: true },
      { userName: 'gw-keeper', fullName: 'عادل فتحي', jobTitle: 'أمين مخزن', role: 'أمين مخزن', dept: 'المخزن', branch: 1 },
    ],
    async extra(ctx) {
      const { http, between, daysAgo } = ctx;
      for (const code of ['GW-SET-7', 'GW-BEDROOM-SET']) {
        const item = ctx.byCode[code];
        await http('PUT', `/items/${item.itemId}`, {
          code, name: item.name, categoryId: item.categoryId, baseUnitId: item.baseUnitId,
          costPrice: item.costPrice, sellPrice: item.sellPrice, vatPct: 14,
          isGrouped: true, isActive: true,
        }, ctx);
        const children = item.grouped ?? [];
        if (!children.length) continue;
        await http('PUT', `/items/${item.itemId}/components`, {
          lines: children.map((childCode) => ({
            childItemId: ctx.byCode[childCode].itemId, quantity: 1,
            unitId: ctx.byCode[childCode].baseUnitId,
          })),
        }, ctx);
      }
      await http('POST', '/quotations', {
        partyId: ctx.customers[1].partyId, validUntil: daysAgo(-21),
        notes: 'عرض سعر تجهيز 12 غرفة فندقية',
        lines: ['GW-BED-160', 'GW-WARDROBE', 'GW-MATTRESS'].map((code) => {
          const item = ctx.byCode[code];
          return { itemId: item.itemId, unitId: item.baseUnitId, quantity: between(8, 14), unitPrice: item.sellPrice, taxPct: item.vatPct };
        }),
      }, ctx);
    },
  },
];
