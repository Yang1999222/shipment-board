/**
 * 常见品牌和它们的别名（日文、中文写法），认品牌时用。
 * 只是起步用的词表：没列在这里的，按商品名第一个英文词认；认错了在「设置 → 标签与分类 → 品牌」里改，改过的以后都沿用。
 * 名字有两个以上单词的要列进来，不然只会认出第一个词。
 */
export const COMMON_BRANDS: readonly (readonly [name: string, ...aliases: string[]])[] = [
  // 数码
  ["Anker", "アンカー", "安克"], ["Soundcore"], ["Eufy"], ["UGREEN", "绿联"], ["Baseus", "倍思"], ["Belkin", "ベルキン"], ["CIO"], ["ELECOM", "エレコム"], ["BUFFALO", "バッファロー"], ["SANWA SUPPLY", "サンワサプライ", "サンワダイレクト"],
  ["Sony", "ソニー", "索尼"], ["Panasonic", "パナソニック", "松下"], ["Apple", "アップル", "苹果"], ["Samsung", "サムスン", "三星"], ["Xiaomi", "シャオミ", "小米"], ["Huawei", "ファーウェイ", "华为"], ["Google", "谷歌"], ["Amazon", "亚马逊"], ["Amazon Basics", "AmazonBasics", "Amazonベーシック"], ["Microsoft", "マイクロソフト", "微软"],
  ["Bose", "ボーズ"], ["JBL"], ["Sennheiser", "ゼンハイザー", "森海塞尔"], ["Audio-Technica", "オーディオテクニカ", "铁三角"], ["Beats", "Beats by Dr. Dre"], ["Bang & Olufsen", "B&O"], ["Marshall", "马歇尔"], ["Shure"], ["Jabra"],
  ["Logitech", "Logicool", "ロジクール", "罗技", "Logitech G"], ["Razer", "レイザー", "雷蛇"], ["HHKB"], ["Keychron"], ["Corsair", "コルセア"], ["SteelSeries"], ["8BitDo", "八位堂"], ["Elgato"],
  ["SanDisk", "サンディスク", "闪迪", "SanDisk Professional"], ["Western Digital", "WD", "ウエスタンデジタル", "西部数据"], ["Seagate", "シーゲイト", "希捷"], ["Crucial", "英睿达"], ["Kingston", "キングストン", "金士顿"], ["Lexar", "雷克沙"], ["Transcend", "トランセンド", "创见"], ["Synology", "群晖"], ["KIOXIA", "キオクシア", "铠侠"],
  ["TP-Link", "TPLink", "普联"], ["NETGEAR"], ["ASUS", "エイスース", "华硕"], ["Acer", "宏碁"], ["Lenovo", "レノボ", "联想"], ["Dell", "デル", "戴尔"], ["HP", "ヒューレットパッカード", "惠普"], ["LG"], ["BenQ", "明基"], ["EIZO"], ["Intel", "インテル", "英特尔"], ["AMD"], ["NVIDIA", "英伟达"], ["MSI", "微星"], ["GIGABYTE", "技嘉"],
  ["Canon", "キヤノン", "キャノン", "佳能"], ["Nikon", "ニコン", "尼康"], ["FUJIFILM", "富士フイルム", "富士胶片"], ["GoPro"], ["DJI", "大疆"], ["Insta360"], ["Garmin", "ガーミン", "佳明"], ["Fitbit"], ["SwitchBot", "スイッチボット"], ["Philips Hue"], ["Philips", "フィリップス", "飞利浦"], ["Kindle"], ["Nothing"],
  ["Nintendo", "任天堂", "ニンテンドー"], ["PlayStation", "プレイステーション"], ["SEGA", "セガ"], ["BANDAI", "バンダイ", "万代"], ["TAMIYA", "タミヤ", "田宫"], ["Good Smile Company", "グッドスマイルカンパニー"], ["LEGO", "レゴ", "乐高"], ["TAKARA TOMY", "タカラトミー", "多美"], ["Pokémon", "Pokemon", "ポケモン", "宝可梦"],
  // 家电、家居
  ["Dyson", "ダイソン", "戴森"], ["Braun", "ブラウン", "博朗"], ["Oral-B", "OralB", "オーラルB", "欧乐B"], ["De'Longhi", "Delonghi", "デロンギ", "德龙"], ["Bosch", "ボッシュ", "博世"], ["Bosch Professional"], ["Makita", "マキタ", "牧田"], ["Karcher", "Kärcher", "ケルヒャー", "卡赫"], ["Siemens", "西门子"], ["Miele", "ミーレ", "美诺"], ["Tefal", "T-fal", "ティファール", "特福"], ["WMF"], ["Zwilling", "ZWILLING J.A. Henckels", "ツヴィリング", "双立人"], ["Fissler", "菲仕乐"], ["Staub", "ストウブ", "珐宝"], ["Le Creuset", "ル・クルーゼ", "ルクルーゼ", "酷彩"], ["Brita", "ブリタ", "碧然德"], ["Nespresso", "ネスプレッソ"],
  ["ZOJIRUSHI", "象印マホービン", "象印"], ["TIGER", "タイガー魔法瓶", "虎牌"], ["THERMOS", "サーモス", "膳魔师"], ["Stanley", "スタンレー"], ["YETI"], ["IRIS OHYAMA", "アイリスオーヤマ", "爱丽思"], ["BALMUDA", "バルミューダ", "巴慕达"], ["Sharp", "シャープ", "夏普"], ["Toshiba", "東芝", "东芝"], ["Hitachi", "日立"], ["OMRON", "オムロン", "欧姆龙"], ["TANITA", "タニタ", "百利达"], ["TESCOM", "テスコム"], ["YA-MAN", "ヤーマン", "雅萌"], ["ReFa", "リファ"], ["Waterpik", "洁碧"], ["Gillette", "ジレット", "吉列"],
  // 穿戴、户外
  ["CASIO", "カシオ", "卡西欧"], ["G-SHOCK", "Gショック"], ["SEIKO", "セイコー", "精工"], ["CITIZEN", "シチズン", "西铁城"], ["Fossil", "フォッシル"], ["adidas", "アディダス", "阿迪达斯"], ["adidas Originals", "アディダスオリジナルス"], ["Nike", "ナイキ", "耐克"], ["PUMA", "プーマ", "彪马"], ["ASICS", "アシックス", "亚瑟士"], ["MIZUNO", "ミズノ", "美津浓"], ["New Balance", "ニューバランス", "新百伦"], ["Under Armour", "アンダーアーマー", "安德玛"], ["The North Face", "ザ・ノース・フェイス", "ノースフェイス", "北面"], ["Columbia", "コロンビア", "哥伦比亚"], ["Patagonia", "パタゴニア", "巴塔哥尼亚"], ["Montbell", "モンベル"], ["Snow Peak", "スノーピーク"], ["Coleman", "コールマン", "科勒曼"], ["CHUMS", "チャムス"], ["Levi's", "Levis", "リーバイス", "李维斯"], ["Calvin Klein", "カルバン・クライン", "カルバンクライン"], ["Tommy Hilfiger", "トミーヒルフィガー"], ["Ralph Lauren", "Polo Ralph Lauren", "ラルフローレン"], ["Crocs", "クロックス", "卡骆驰"], ["Birkenstock", "ビルケンシュトック", "勃肯"], ["Dr. Martens", "Dr.Martens", "ドクターマーチン", "马丁博士"], ["Samsonite", "サムソナイト", "新秀丽"], ["Shimano", "シマノ", "禧玛诺"], ["DAIWA", "ダイワ", "达亿瓦"], ["Leatherman", "レザーマン"], ["Victorinox", "ビクトリノックス", "维氏"],
  // 个护、母婴、食品
  ["SHISEIDO", "資生堂", "资生堂"], ["SK-II", "SK2"], ["KOSE", "コーセー", "高丝"], ["Kao", "花王"], ["Biore", "ビオレ", "碧柔"], ["ROHTO", "ロート製薬", "乐敦"], ["Hada Labo", "肌ラボ"], ["CeraVe"], ["Neutrogena", "ニュートロジーナ", "露得清"], ["La Roche-Posay", "ラロッシュポゼ", "理肤泉"], ["L'Oréal", "L'Oreal", "L'Oréal Paris", "ロレアル", "欧莱雅"], ["Nivea", "ニベア", "妮维雅"], ["Weleda", "ヴェレダ", "维蕾德"], ["Pigeon", "ピジョン", "贝亲"], ["Combi", "コンビ", "康贝"], ["Aprica", "アップリカ", "阿普丽佳"], ["Ergobaby", "エルゴベビー"], ["Aptamil", "爱他美"], ["Meiji", "明治"], ["NOW Foods"], ["Nature Made", "ネイチャーメイド", "莱萃美"], ["Optimum Nutrition", "欧恩特"], ["DHC"], ["FANCL", "ファンケル"],
  // 文具
  ["PILOT", "パイロット", "百乐"], ["ZEBRA", "ゼブラ", "斑马牌"], ["PENTEL", "ぺんてる", "派通"], ["Lamy", "ラミー", "凌美"], ["Kokuyo", "コクヨ", "国誉"], ["Faber-Castell", "ファーバーカステル", "辉柏嘉"], ["STAEDTLER", "ステッドラー", "施德楼"], ["Moleskine", "モレスキン"],
];

/** 也是常用词的品牌：只有写在商品名最前面才算（中间出现的多半是「锋利」「老虎」这类意思）。 */
export const START_ONLY = new Set(["sharp", "tiger", "zebra", "pilot", "crucial", "combi", "nothing", "beats", "apple", "amazon", "google", "stanley", "marshall", "citizen", "columbia", "fossil", "patagonia", "intel", "shure", "苹果", "小米", "明治", "日立"]);

/** 「Apple Watch用」「Switch対応」里的是适用机型。这几个品牌后面紧跟「用 / 対応」时不当成这件货的品牌。 */
export const HOST_BRANDS = new Set(["Apple", "Nintendo", "PlayStation", "Samsung", "Google", "Kindle", "Amazon", "Dyson", "GoPro", "Garmin", "Xiaomi", "Huawei"]);
