/**
 * 「一键加常用分类」的预设：每个二级配中、英、日、德四种语言的品类词。
 * 只写「是什么东西」的词；光看这个词说不准是什么的（band、game、switch、box）不放。匹配规则见 categoryMatch.ts。
 *
 * series 是市面上常见的产品系列名（商品名常常只写牌子和系列）。按常识列，每个二级都是 7 个，不偏哪一类；
 * 牌子什么都卖，所以不放单独的牌子名；短的、普通词要和牌子写在一起。比品类词弱：见 categoryMatch.ts 第 5 条。
 */
import { matchText } from "./categoryMatch.ts";

export type CategoryPreset = { name: string; color: string; children: { name: string; keywords: string[] }[] };
type Source = { name: string; color: string; children: { name: string; keywords: string[]; series: string }[] };

const w = (s: string) => [...new Set(s.split(/[,\n]/).map((x) => x.trim()).filter(Boolean))];

const SOURCE: Source[] = [
  {
    name: "数码电子",
    color: "teal",
    children: [
      {
        name: "耳机音频",
        keywords: w(`耳机, 耳塞, 耳麦, 音箱, 音响, 回音壁, 功放
          earbuds, earbud, headphone, earphone, headset, speaker, soundbar, amplifier
          イヤホン, イヤフォン, ヘッドホン, ヘッドフォン, ヘッドセット, スピーカー, サウンドバー, アンプ
          kopfhörer, ohrhörer, lautsprecher, verstärker`),
        series: "airpods, galaxy buds, quietcomfort, soundlink, soundcore liberty, momentum 4, openrun",
      },
      {
        name: "手机配件",
        keywords: w(`充电宝, 移动电源, 充电器, 充电头, 数据线, 充电线, 手机壳, 保护膜, 钢化膜, 手机支架
          power bank, powerbank, charger, charging cable, usb cable, usb-c cable, cable, phone case, screen protector, phone holder, phone stand, charging station
          モバイルバッテリー, 充電器, 充電ケーブル, ケーブル, スマホケース, スマホカバー, 保護フィルム, ガラスフィルム, スマホスタンド, スマホホルダー
          ladegerät, ladekabel, netzteil, handyhülle, schutzhülle, schutzfolie, panzerglas, handyhalterung, ladestation`),
        series: "anker powercore, anker nano, boostcharge, ugreen nexode, spigen tough armor, otterbox defender, baseus blade",
      },
      {
        name: "智能穿戴",
        keywords: w(`手环, 手表, 智能表, 表带, 智能戒指, 腕表
          watch, smartwatch, wristwatch, watch band, watch strap, smart band, fitness tracker, activity tracker, smart ring
          スマートウォッチ, ウォッチ, 腕時計, スマートバンド, 活動量計, スマートリング, 時計バンド
          armbanduhr, sportuhr, laufuhr, fitnesstracker, uhrenarmband, fitnessarmband`),
        series: "apple watch, galaxy watch, pixel watch, forerunner, fitbit charge, amazfit gtr, g-shock",
      },
      {
        name: "电脑周边",
        keywords: w(`键盘, 鼠标, 鼠标垫, 硬盘, 固态硬盘, 内存条, 存储卡, 显示器, 扩展坞, 路由器, 显卡, 主板, 打印机, 摄像头
          keyboard, mouse, mouse pad, ssd, hard drive, memory card, microsd, usb flash drive, monitor, docking station, usb hub, router, graphics card, motherboard, printer, webcam, trackball
          キーボード, マウス, マウスパッド, ハードディスク, メモリーカード, usbメモリ, モニター, ディスプレイ, ドッキングステーション, ルーター, プリンター, ウェブカメラ
          tastatur, maus, mauspad, festplatte, speicherkarte, bildschirm, grafikkarte, drucker`),
        series: "mx master, mx keys, deathadder, blackwidow, ultrasharp, samsung 990 pro, wd my passport",
      },
      {
        name: "手机平板电脑",
        keywords: w(`智能手机, 平板电脑, 笔记本电脑, 电子书阅读器, 迷你主机
          smartphone, tablet pc, android tablet, laptop, notebook computer, mini pc, e-reader, ereader
          スマートフォン, タブレット, ノートパソコン, ミニpc, 電子書籍リーダー
          tablet-pc, tablet computer`),
        series: "galaxy tab, kindle paperwhite, macbook air, macbook pro, ipad pro, thinkpad, surface pro",
      },
      {
        name: "相机摄影",
        keywords: w(`相机, 镜头, 三脚架, 云台, 无人机, 稳定器, 补光灯
          camera, camera lens, tripod, gimbal, drone, ring light, camcorder
          カメラ, レンズ, 三脚, ジンバル, ドローン, ビデオカメラ
          kamera, objektiv, stativ, drohne`),
        series: "gopro hero, osmo pocket, osmo action, instax mini, canon eos, nikon z6, lumix",
      },
      {
        name: "麦克风录音",
        keywords: w(`麦克风, 话筒, 录音笔, 录音机, 声卡
          microphone, mic, wireless mic, voice recorder, audio interface
          マイク, マイクロホン, ワイヤレスマイク, ボイスレコーダー, icレコーダー, オーディオインターフェース
          mikrofon, funkmikrofon, ansteckmikrofon, diktiergerät`),
        series: "dji mic, rode wireless go, blue yeti, shure mv7, hollyland lark, scarlett 2i2, zoom h1n",
      },
      {
        name: "影音智能家居",
        keywords: w(`投影仪, 电视机, 电视盒子, 智能门锁, 智能插座, 门铃, 监控摄像头
          projector, streaming stick, smart plug, smart lock, video doorbell, security camera, smart display
          プロジェクター, テレビ, スマートプラグ, スマートロック, スマートリモコン, ドアホン, 防犯カメラ
          beamer, fernseher, smarte steckdose, türklingel, überwachungskamera`),
        series: "fire tv stick, chromecast, echo dot, nest hub, philips hue, roku express, homepod",
      },
    ],
  },
  {
    name: "运动健康",
    color: "blue",
    children: [
      {
        name: "运动装备",
        keywords: w(`瑜伽垫, 瑜伽, 球拍, 护膝, 哑铃, 跳绳, 筋膜枪, 弹力带
          yoga mat, yoga, racket, dumbbell, kettlebell, resistance band, jump rope, knee brace, massage gun, foam roller, golf club
          ヨガマット, ラケット, ダンベル, 縄跳び, サポーター, トレーニングチューブ, ゴルフクラブ, ゴルフボール
          yogamatte, hantel, springseil, schläger, kniebandage, massagepistole`),
        series: "theragun, selecttech, trx suspension, titleist pro v1, manduka pro, yonex astrox, wilson blade",
      },
      {
        name: "营养保健",
        keywords: w(`维生素, 鱼油, 蛋白粉, 益生菌, 保健品, 叶黄素
          vitamin, multivitamin, protein powder, supplement, omega-3, probiotic, creatine, collagen
          サプリ, サプリメント, ビタミン, プロテイン, 乳酸菌, コラーゲン
          nahrungsergänzung, eiweißpulver, proteinpulver, fischöl, kreatin`),
        series: "gold standard whey, impact whey, centrum advance, orthomol immun, doppelherz aktiv, アリナミンex, ザバス ホエイ",
      },
      {
        name: "健康仪器",
        keywords: w(`体重秤, 体脂秤, 体脂称, 血压计, 体温计, 血氧仪, 按摩仪, 心率带
          body scale, bathroom scale, smart scale, blood pressure, pressure monitor, thermometer, pulse oximeter, heart rate monitor, chest strap, massager
          体重計, 体組成計, 血圧計, 体温計, マッサージ器, マッサージャー, 心拍計, 心拍センサー
          körperwaage, personenwaage, blutdruckmessgerät, fieberthermometer, massagegerät, herzfrequenzmesser, brustgurt`),
        series: "withings body, omron evolv, thermoscan, polar h10, innerscan, renpho eyeris, beurer em 49",
      },
      {
        name: "户外骑行",
        keywords: w(`帐篷, 睡袋, 登山杖, 头灯, 手电筒, 露营灯, 骑行头盔, 码表
          tent, sleeping bag, trekking pole, headlamp, flashlight, camping lantern, bike helmet, bike computer, bike light
          テント, 寝袋, トレッキングポール, ヘッドライト, 懐中電灯, ランタン, 自転車ヘルメット, サイクルコンピューター
          zelt, schlafsack, wanderstöcke, stirnlampe, taschenlampe, fahrradhelm, fahrradcomputer, fahrradlicht`),
        series: "garmin edge, wahoo elemnt, petzl actik, coleman sundome, msr hubba, nitecore nu25, ledlenser p7",
      },
    ],
  },
  {
    name: "家居",
    color: "amber",
    children: [
      {
        name: "厨房用品",
        keywords: w(`锅, 炒锅, 刀具, 菜刀, 水杯, 杯子, 保温杯, 砧板, 餐具
          mug, frying pan, saucepan, cookware, kitchen knife, chef knife, water bottle, tumbler, cutting board, lunch box, cutlery
          フライパン, 鍋, 包丁, マグカップ, マグボトル, 水筒, タンブラー, まな板, 弁当箱, 食器
          bratpfanne, pfanne, kochtopf, kochmesser, küchenmesser, trinkflasche, thermobecher, tasse, schneidebrett, brotdose, besteck`),
        series: "stanley quencher, hydro flask, le creuset, zwilling pro, staub cocotte, lodge cast iron, victorinox fibrox",
      },
      {
        name: "家居收纳",
        keywords: w(`收纳, 收纳盒, 收纳箱, 收纳包, 收纳袋, 置物架, 整理箱
          storage box, storage bag, storage bin, storage case, storage rack, organizer, organiser, shelf
          収納ボックス, 収納ケース, 収納バッグ, 収納, 整理棚
          aufbewahrungsbox, aufbewahrung, aufbewahrungstasche, regal`),
        series: "ikea skadis, ikea kallax, ikea samla, ikea raskog, really useful box, sterilite clearview, elfa decor",
      },
      {
        name: "滤网耗材",
        keywords: w(`滤网, 滤芯, 滤纸, 吸尘袋
          filter, replacement filter, filter cartridge, vacuum bag
          フィルター, カートリッジ, 紙パック
          ersatzfilter, filterkartusche, staubsaugerbeutel`),
        series: "brita maxtra, claris smart, トレビーノ, クリンスイ, melitta pro aqua, philips aquaclean, swirl ecopor",
      },
      {
        name: "家用电器",
        keywords: w(`吸尘器, 扫地机器人, 空气净化器, 加湿器, 除湿机, 电风扇, 取暖器, 咖啡机, 电饭煲, 空气炸锅, 电热水壶, 熨斗, 搅拌机
          vacuum cleaner, robot vacuum, air purifier, humidifier, dehumidifier, electric fan, space heater, coffee maker, coffee machine, espresso machine, rice cooker, air fryer, electric kettle, blender, toaster
          掃除機, ロボット掃除機, 空気清浄機, 加湿器, 除湿機, 扇風機, ヒーター, コーヒーメーカー, 炊飯器, 電気ケトル, ミキサー, トースター, アイロン
          staubsauger, saugroboter, luftreiniger, luftbefeuchter, heizlüfter, kaffeemaschine, reiskocher, heißluftfritteuse, wasserkocher, standmixer`),
        series: "roomba, dyson v15, airfryer xxl, vitamix, thermomix, delonghi magnifica, roborock s8",
      },
      {
        name: "家纺灯具",
        keywords: w(`枕头, 被子, 毛毯, 毛巾, 床单, 台灯, 灯泡, 窗帘
          pillow, blanket, duvet, towel, bed sheet, desk lamp, table lamp, light bulb, curtain
          枕, 布団, 毛布, タオル, シーツ, デスクライト, 電球, カーテン
          kopfkissen, bettdecke, wolldecke, handtuch, bettwäsche, schreibtischlampe, tischlampe, glühbirne, vorhang`),
        series: "tempur original, tempur cloud, benq screenbar, dyson lightcycle, エアウィーヴ, anglepoise type 75, ikea tertial",
      },
    ],
  },
  {
    name: "玩具",
    color: "pink",
    children: [
      {
        name: "模型手办",
        keywords: w(`手办, 模型, 积木, 盲盒
          figure, figurine, action figure, model kit, building blocks, building set, diecast
          フィギュア, プラモデル, ガンプラ, ミニカー, ブロック
          sammelfigur, actionfigur, modellbausatz, bausteine, klemmbausteine`),
        series: "lego technic, lego star wars, lego city, ねんどろいど, nendoroid, gundam, funko pop",
      },
      {
        name: "游戏",
        keywords: w(`游戏机, 游戏卡带, 卡带, 手柄, 掌机
          video game, game console, gaming console, game controller, gamepad, joystick, controller
          ゲーム機, ゲームソフト, コントローラー, switchソフト, ps5ソフト
          spielekonsole, konsole, videospiel`),
        series: "nintendo switch, switch 2, ps5, playstation 5, xbox series, dualsense, steam deck",
      },
      {
        name: "卡牌桌游",
        keywords: w(`卡牌, 桌游, 集换式卡牌, 补充包
          trading card, trading card game, card game, booster pack, booster box, board game
          カードゲーム, トレーディングカード, 拡張パック, ボードゲーム
          kartenspiel, sammelkarten, brettspiel, gesellschaftsspiel`),
        series: "ポケモンカード, pokemon tcg, magic the gathering, disney lorcana, carcassonne, one piece card, ticket to ride",
      },
      {
        name: "毛绒益智玩具",
        keywords: w(`玩具, 毛绒玩具, 公仔, 玩偶, 拼图
          toy, plush, plushie, stuffed animal, doll, jigsaw puzzle, puzzle
          おもちゃ, ぬいぐるみ, 人形, ジグソーパズル, パズル
          spielzeug, plüschtier, kuscheltier, puppe`),
        series: "jellycat bashful, squishmallows, sylvanian families, gravitrax, brio world, play-doh, rubik's cube",
      },
    ],
  },
  {
    name: "个护",
    color: "violet",
    children: [
      {
        name: "美妆护肤",
        keywords: w(`面霜, 精华, 精华液, 口红, 香水, 防晒, 防晒霜, 面膜, 乳液, 化妆水, 粉底, 眼影, 卸妆, 洗面奶
          serum, face cream, hand cream, moisturizer, sunscreen, perfume, eau de parfum, eau de toilette, lipstick, face mask, foundation, mascara, cleanser
          美容液, 化粧水, 乳液, 日焼け止め, 口紅, リップ, フェイスマスク, 洗顔, ファンデーション, クレンジング
          gesichtscreme, handcreme, sonnencreme, lippenstift, parfüm, gesichtsmaske`),
        series: "hada labo gokujyun, anthelios, double wear, biore uv, アネッサ, sk-ii essence, rouge dior",
      },
      {
        name: "个人护理",
        keywords: w(`牙刷, 电动牙刷, 牙膏, 冲牙器, 剃须刀, 剃须, 洗发水, 洗发, 护发素, 沐浴露, 沐浴, 吹风机, 卷发棒, 理发器, 脱毛仪
          toothbrush, toothpaste, water flosser, shaver, razor, shampoo, conditioner, body wash, hair dryer, hair straightener, hair trimmer, epilator
          歯ブラシ, 歯磨き粉, 口腔洗浄器, シェーバー, シャンプー, トリートメント, ボディソープ, ドライヤー, ヘアアイロン, バリカン, 脱毛器
          zahnbürste, zahnpasta, munddusche, rasierer, duschgel, haartrockner, glätteisen, bartschneider`),
        series: "oral-b io, sonicare, airwrap, braun series 9, waterpik, philips oneblade, philips lumea",
      },
    ],
  },
  {
    name: "服饰",
    color: "green",
    children: [
      {
        name: "服装",
        keywords: w(`外套, 衬衫, 卫衣, 裤, 裤子, t恤, 毛衣, 羽绒服, 连衣裙, 袜子, 帽子, 手套, 围巾
          jacket, shirt, t-shirt, hoodie, sweater, coat, trousers, jeans, dress, socks, beanie, gloves, scarf
          ジャケット, シャツ, tシャツ, パーカー, セーター, コート, ズボン, ジーンズ, ワンピース, 靴下, ソックス, 帽子, 手袋, マフラー
          jacke, hemd, pullover, mantel, hose, kleid, socken, mütze, handschuhe, schal`),
        series: "nano puff, nuptse, heattech, ヒートテック, levi's 501, uniqlo airism, nike tech fleece",
      },
      {
        name: "鞋包",
        keywords: w(`运动鞋, 跑鞋, 靴, 靴子, 凉鞋, 拖鞋, 背包, 双肩包, 手提包, 钱包, 行李箱
          sneaker, shoes, running shoes, boots, sandals, slippers, backpack, handbag, tote bag, shoulder bag, wallet, suitcase
          スニーカー, シューズ, ブーツ, サンダル, スリッパ, リュック, バックパック, ショルダーバッグ, トートバッグ, 財布, スーツケース
          schuhe, turnschuhe, laufschuhe, stiefel, sandalen, hausschuhe, rucksack, handtasche, umhängetasche, geldbörse, koffer`),
        series: "air force 1, nike air max, ultraboost, stan smith, chuck taylor, kanken, le pliage",
      },
      {
        name: "首饰眼镜",
        keywords: w(`项链, 耳环, 耳钉, 手链, 戒指, 墨镜, 太阳镜, 眼镜
          necklace, earrings, bracelet, sunglasses, eyeglasses
          ネックレス, ピアス, イヤリング, ブレスレット, サングラス, メガネ, 眼鏡
          halskette, ohrringe, armkette, sonnenbrille, brille`),
        series: "ray-ban wayfarer, ray-ban aviator, oakley holbrook, oakley radar, pandora moments, tiffany t1, jins screen",
      },
    ],
  },
  {
    name: "生活其他",
    color: "orange",
    children: [
      {
        name: "食品饮料",
        keywords: w(`零食, 巧克力, 糖果, 饼干, 茶叶, 咖啡豆, 咖啡粉, 奶粉
          chocolate, snacks, candy, cookies, green tea, black tea, coffee beans, ground coffee, instant coffee
          お菓子, チョコレート, クッキー, 緑茶, 紅茶, コーヒー豆, インスタントコーヒー
          schokolade, süßigkeiten, kekse, kaffeebohnen, gemahlener kaffee`),
        series: "pocky, haribo goldbären, lindt lindor, ferrero rocher, ritter sport, toblerone, twinings earl grey",
      },
      {
        name: "母婴宠物",
        keywords: w(`奶瓶, 纸尿裤, 婴儿车, 安全座椅, 猫粮, 狗粮, 猫砂, 宠物用品
          baby bottle, diapers, stroller, car seat, pacifier, cat food, dog food, cat litter
          哺乳瓶, おむつ, ベビーカー, チャイルドシート, おしゃぶり, キャットフード, ドッグフード, 猫砂
          babyflasche, windeln, kinderwagen, kindersitz, schnuller, katzenfutter, hundefutter, katzenstreu`),
        series: "pampers premium, philips avent, aptamil, bugaboo fox, cybex cloud, royal canin, whiskas",
      },
      {
        name: "图书文具",
        keywords: w(`图书, 漫画, 画册, 笔记本子, 钢笔, 圆珠笔, 文具, 黑胶唱片
          paperback, hardcover, comic, manga, notebook paper, fountain pen, ballpoint pen, vinyl record, blu-ray
          書籍, コミック, 画集, 手帳, 万年筆, ボールペン, シャープペンシル, 文房具
          taschenbuch, notizbuch, füllfederhalter, füller, kugelschreiber, schallplatte`),
        series: "lamy safari, moleskine classic, hobonichi techo, pilot kakuno, leuchtturm1917, kuru toga, frixion ball",
      },
      {
        name: "工具汽车",
        keywords: w(`电钻, 螺丝刀, 工具箱, 工具套装, 万用表, 行车记录仪, 车载充电器, 雨刷
          cordless drill, power drill, screwdriver, tool set, tool kit, multimeter, multitool, dash cam, car charger, wiper blade
          電動ドリル, ドライバーセット, 工具セット, テスター, ドライブレコーダー, カーチャージャー, ワイパー
          akkuschrauber, bohrmaschine, schraubendreher, werkzeugkoffer, werkzeugset, multimeter, dashcam, scheibenwischer`),
        series: "leatherman wave, bosch ixo, wera kraftform, knipex cobra, dremel 4000, nextbase 622gw, viofo a129",
      },
    ],
  },
];

const SERIES = SOURCE.flatMap((p) => p.children.flatMap((c) => w(c.series)));
/** 系列名（matchText 之后的写法）：认的时候比品类词弱 */
export const SERIES_KEYS: ReadonlySet<string> = new Set(SERIES.map(matchText));

export const CATEGORY_PRESETS: CategoryPreset[] = SOURCE.map((p) => ({
  name: p.name,
  color: p.color,
  children: p.children.map((c) => ({ name: c.name, keywords: [...c.keywords, ...w(c.series)] })),
}));
