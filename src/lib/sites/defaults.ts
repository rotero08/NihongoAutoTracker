/**
 * ── Built-in Site Lists ──────────────────────────────────────────────────────
 *
 * Where the reading timer stays hidden ("never") and where it shows without
 * looking at the page ("always"). An entry matches the host and its subdomains
 * on label boundaries; the most specific entry wins; user entries beat these.
 * Users switch entries off in settings; the lists themselves are not stored.
 */

export const DEFAULT_SKIP_GROUPS = {
  app: ['youtube.com', 'youtu.be', 'nihongotracker.app'],

  search: [
    'www.google.com', 'www.google.com.co', 'www.google.es', 'www.google.com.mx', 'www.google.com.ar',
    'www.google.com.pe', 'www.google.cl', 'www.google.com.ec', 'www.google.com.br', 'www.google.co.uk',
    'www.google.ca', 'www.google.de', 'www.google.fr', 'www.google.it', 'www.google.co.kr',
    'www.google.com.tw', 'www.google.com.hk', 'www.bing.com', 'duckduckgo.com', 'search.brave.com',
    'ecosia.org', 'startpage.com', 'kagi.com', 'qwant.com', 'yandex.com', 'yandex.ru', 'ya.ru',
    'baidu.com', 'sogou.com', 'so.com',
  ],

  mail: [
    'mail.google.com', 'mail.proton.me', 'outlook.live.com', 'outlook.office.com',
    'outlook.office365.com', 'outlook.cloud.microsoft', 'mail.aol.com', 'app.fastmail.com',
    'mail.zoho.com', 'app.tuta.com', 'mail.ru',
  ],

  // Mixed-language platforms. x.com, twitter.com and reddit.com carry a lot of
  // Japanese and are left to detection.
  social: [
    'facebook.com', 'instagram.com', 'threads.com', 'threads.net',
    'tiktok.com', 'linkedin.com', 'pinterest.com', 'tumblr.com', 'snapchat.com',
    'bsky.app', 'mastodon.social', 'vk.com', 'ok.ru', 'quora.com', 'weibo.com', 'douyin.com',
    'xiaohongshu.com',
  ],

  chat: [
    'web.whatsapp.com', 'web.telegram.org', 'messenger.com', 'discord.com', 'slack.com',
    'teams.microsoft.com', 'teams.live.com', 'teams.cloud.microsoft', 'zoom.us', 'meet.google.com',
    'chat.google.com', 'messages.google.com',
  ],

  video: [
    'netflix.com', 'primevideo.com', 'disneyplus.com', 'max.com', 'hbomax.com', 'hulu.com',
    'paramountplus.com', 'peacocktv.com', 'tv.apple.com', 'crunchyroll.com', 'twitch.tv', 'kick.com',
    'vimeo.com', 'dailymotion.com', 'rumble.com', 'pluto.tv', 'vix.com', 'mubi.com', 'filmin.es',
    'spotify.com', 'music.apple.com', 'music.amazon.com', 'deezer.com', 'soundcloud.com', 'tidal.com',
    'bilibili.com', 'youku.com', 'iqiyi.com', 'tving.com', 'wavve.com', 'sooplive.com',
    'caracoltv.com', 'rtvcplay.co', 'clarovideo.com',
  ],

  shopping: [
    'www.amazon.com', 'www.amazon.com.mx', 'www.amazon.es', 'www.amazon.com.br', 'www.amazon.de',
    'www.amazon.co.uk', 'www.amazon.fr', 'www.amazon.it', 'www.amazon.ca', 'www.amazon.in',
    'ebay.com', 'aliexpress.com', 'alibaba.com', 'temu.com', 'shein.com', 'walmart.com',
    'target.com', 'bestbuy.com', 'etsy.com',
    'mercadolibre.com', 'mercadolibre.com.co', 'mercadolibre.com.ar', 'mercadolibre.com.mx',
    'mercadolibre.com.pe', 'mercadolibre.cl', 'mercadolivre.com.br',
    'falabella.com', 'falabella.com.co', 'exito.com', 'alkosto.com', 'ktronix.com',
    'homecenter.com.co', 'olimpica.com', 'tiendasjumbo.co', 'rappi.com', 'rappi.com.co',
    'taobao.com', 'tmall.com', 'jd.com', 'pinduoduo.com', '1688.com',
    'coupang.com', 'gmarket.co.kr', '11st.co.kr',
    'store.steampowered.com', 'steamcommunity.com', 'store.epicgames.com',
    'booking.com', 'airbnb.com', 'airbnb.com.co', 'expedia.com', 'despegar.com.co',
    'avianca.com', 'latamairlines.com',
  ],

  finance: [
    'bancolombia.com', 'davivienda.com', 'bbva.com.co', 'bancodebogota.com', 'avvillas.com.co',
    'bancopopular.com.co', 'bancocajasocial.com', 'scotiabankcolpatria.com', 'itau.co',
    'bancofalabella.com.co', 'nequi.com.co', 'daviplata.com', 'nu.com.co', 'lulobank.com',
    'paypal.com', 'wise.com', 'payoneer.com', 'mercadopago.com', 'mercadopago.com.co',
    'revolut.com', 'chase.com', 'bankofamerica.com', 'wellsfargo.com', 'n26.com', 'binance.com',
    'coinbase.com', 'tradingview.com',
  ],

  // Colombian government and education
  colombia: ['gov.co', 'edu.co', 'claro.com.co', 'tigo.com.co', 'movistar.co', 'etb.com',
    'computrabajo.com', 'elempleo.com'],

  dev: [
    'github.com', 'gitlab.com', 'bitbucket.org', 'stackoverflow.com', 'npmjs.com', 'pypi.org',
    'crates.io', 'hub.docker.com', 'codepen.io', 'codesandbox.io', 'stackblitz.com', 'replit.com',
    'vercel.com', 'netlify.com', 'dash.cloudflare.com', 'console.aws.amazon.com',
    'console.cloud.google.com', 'console.firebase.google.com', 'portal.azure.com',
    'colab.research.google.com', 'kaggle.com', 'huggingface.co', 'leetcode.com', 'hackerrank.com',
    'overleaf.com', 'news.ycombinator.com',
  ],

  productivity: [
    'docs.google.com', 'drive.google.com', 'calendar.google.com', 'keep.google.com',
    'photos.google.com', 'translate.google.com', 'classroom.google.com', 'contacts.google.com',
    'accounts.google.com', 'myaccount.google.com', 'login.microsoftonline.com', 'login.live.com',
    'onedrive.live.com', 'office.com', 'm365.cloud.microsoft', 'sharepoint.com', 'www.icloud.com',
    'dropbox.com', 'box.com', 'notion.so', 'notion.com', 'figma.com', 'canva.com', 'miro.com',
    'trello.com', 'atlassian.net', 'asana.com', 'monday.com', 'clickup.com', 'airtable.com',
    'evernote.com', 'todoist.com', 'deepl.com',
  ],

  ai: [
    'chatgpt.com', 'chat.openai.com', 'claude.ai', 'gemini.google.com', 'aistudio.google.com',
    'notebooklm.google.com', 'copilot.microsoft.com', 'perplexity.ai', 'chat.deepseek.com',
    'grok.com', 'chat.mistral.ai', 'poe.com', 'character.ai', 'meta.ai', 'kimi.com',
    'chat.qwen.ai', 'doubao.com',
  ],

  reference: ['wikipedia.org', 'wiktionary.org'],

  newsEnglish: [
    'nytimes.com', 'washingtonpost.com', 'theguardian.com', 'wsj.com', 'apnews.com',
    'cnn.com', 'foxnews.com', 'nbcnews.com', 'cbsnews.com', 'usatoday.com', 'npr.org',
    'bbc.co.uk', 'forbes.com', 'businessinsider.com', 'techcrunch.com', 'theverge.com',
    'arstechnica.com', 'wired.com', 'cnet.com', 'espn.com', 'time.com', 'yahoo.com', 'aol.com',
    // English-language media about Japan (currently trigger the overlay through the allow list)
    'asia.nikkei.com', 'japannews.yomiuri.co.jp', 'japantimes.co.jp', 'japantoday.com',
    'tokyoreporter.com', 'english.kyodonews.net', 'soranews24.com',
  ],

  newsSpanish: [
    'eltiempo.com', 'elespectador.com', 'semana.com', 'larepublica.co', 'portafolio.co',
    'pulzo.com', 'infobae.com', 'bluradio.com', 'caracol.com.co', 'noticiascaracol.com',
    'noticiasrcn.com', 'wradio.com.co', 'lafm.com.co', 'elcolombiano.com', 'elheraldo.co',
    'vanguardia.com', 'elpais.com.co', 'eluniversal.com.co', 'elpais.com', 'elmundo.es', 'abc.es',
    'lavanguardia.com', 'marca.com', 'as.com', '20minutos.es', 'clarin.com', 'lanacion.com.ar',
    'milenio.com', 'eluniversal.com.mx', 'univision.com', 'telemundo.com', 'rtve.es',
  ],

  newsOther: [
    'lemonde.fr', 'lefigaro.fr', 'spiegel.de', 'bild.de', 'zeit.de', 'globo.com', 'uol.com.br',
    'repubblica.it', 'corriere.it', 'dzen.ru', 'lenta.ru', 'rbc.ru',
  ],

  chinese: [
    'qq.com', '163.com', 'sohu.com', 'sina.com.cn', 'zhihu.com', 'csdn.net', 'juejin.cn',
    'douban.com', 'ifeng.com', 'toutiao.com', 'thepaper.cn', 'people.com.cn', 'xinhuanet.com',
    'chinadaily.com.cn', 'news.cn', 'cctv.com', 'feishu.cn', 'ltn.com.tw', 'udn.com', 'chinatimes.com',
    'gamer.com.tw', 'ptt.cc', 'dcard.tw', 'hk01.com',
  ],

  korean: [
    'naver.com', 'daum.net', 'tistory.com', 'kakao.com', 'nate.com', 'chosun.com', 'joongang.co.kr',
    'hani.co.kr', 'khan.co.kr', 'ytn.co.kr', 'yna.co.kr', 'hankyung.com',
    'dcinside.com', 'fmkorea.com', 'ruliweb.com', 'namu.wiki', 'arca.live',
  ],
} as const;

export type SkipGroupId = keyof typeof DEFAULT_SKIP_GROUPS;

export const SKIP_GROUP_LABELS: Record<SkipGroupId, string> = {
  app: 'This extension and YouTube',
  search: 'Search engines',
  mail: 'Mail',
  social: 'Social networks',
  chat: 'Chat and calls',
  video: 'Video and music',
  shopping: 'Shopping and travel',
  finance: 'Banking and finance',
  colombia: 'Colombian government, education and services',
  dev: 'Programming',
  productivity: 'Documents and productivity',
  ai: 'AI assistants',
  reference: 'Reference (other languages)',
  newsEnglish: 'News in English',
  newsSpanish: 'News in Spanish',
  newsOther: 'News in other languages',
  chinese: 'Chinese sites',
  korean: 'Korean sites',
};

export const DEFAULT_SKIP: readonly string[] = Object.values(DEFAULT_SKIP_GROUPS).flat();

/** Japanese editions living under a skipped domain. */
export const JP_EXCEPTIONS = [
  'ja.wikipedia.org', 'ja.m.wikipedia.org', 'ja.wiktionary.org', 'ja.m.wiktionary.org',
  'ja.stackoverflow.com', 'jp.quora.com', 'jp.wsj.com', 'japan.cnet.com', 'japan.hani.co.kr',
  'jp.yna.co.kr', 'j.people.com.cn', 'jp.xinhuanet.com', 'jp.news.cn',
] as const;

export const DEFAULT_ALLOW: readonly string[] = [
  'nhk.or.jp', 'nhk.jp', 'web.nhk', 'news.yahoo.co.jp', 'yomiuri.co.jp', 'asahi.com',
  'mainichi.jp', 'nikkei.com', 'watanoc.com', 'aozora.gr.jp', 'syosetu.com', 'kakuyomu.jp',
  'pixiv.net', 'comic-walker.com', 'jisho.org', 'wanikani.com', 'bunpro.jp', 'satorireader.com',
  'reader.ttsu.app', 'app.yatsu.moe',
  ...JP_EXCEPTIONS,
];

/** English sections of allowed news sites: there the built-in "always" does not apply. */
export const ALLOW_PATH_EXCLUSIONS = [
  'www3.nhk.or.jp/nhkworld/',
  'www.asahi.com/ajw/',
  'mainichi.jp/english/',
] as const;

/* Full default lists of v4.1.0 to v4.6.1: what a list stored by those versions
   is compared against to find the user's own changes. */
export const LEGACY_SKIP = [
  'youtube.com', 'youtu.be', 'music.youtube.com', 'nihongotracker.app', 'mail.google.com', 'mail.proton.me',
] as const;

export const LEGACY_ALLOW = [
  'nhk.or.jp', 'nhk.jp', 'news.yahoo.co.jp', 'yomiuri.co.jp', 'asahi.com', 'mainichi.jp', 'nikkei.com',
  'tokyoreporter.com', 'watanoc.com', 'aozora.gr.jp', 'syosetu.com', 'kakuyomu.jp', 'pixiv.net',
  'nicovideo.jp', 'comic-walker.com', 'manga-raw.club', 'jisho.org', 'wanikani.com', 'bunpro.jp',
  'satorireader.com', 'reader.ttsu.app', 'app.yatsu.moe', 'manga.manabe.es',
] as const;
