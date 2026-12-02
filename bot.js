
const admin = require("firebase-admin");
const crypto = require("crypto");
const Parser = require("rss-parser");
const axios = require("axios");
const cheerio = require("cheerio");

const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT;
if (!serviceAccountJson) {
  throw new Error("Missing FIREBASE_SERVICE_ACCOUNT GitHub Secret");
}

admin.initializeApp({
  credential: admin.credential.cert(JSON.parse(serviceAccountJson))
});

const db = admin.firestore();

const rssParser = new Parser({
  timeout: 15000,
  headers: { "User-Agent": "AyurvedaAppBot/1.0" }
});

const CONCURRENCY = 5;
const MAX_HTML_ITEMS = 30;
const REQUEST_TIMEOUT = 15000;

const KEYWORDS = [
  "ayurveda", "ayurvedic", "ayush", "bams", "ccras",
  "ncism", "medical officer", "amo", "aiapget",
  "panchakarma", "nia jaipur", "itra", "rasashastra",
  "dravyaguna", "kayachikitsa", "shalya",
  "recruitment", "vacancy", "walk-in-interview",
  "appointment", "admission", "notification",
  "research fellow", "project fellow"
];

function hasKeyword(value = "") {
  const lower = value.toLowerCase();
  return KEYWORDS.some(keyword => lower.includes(keyword));
}

function makeHash(value) {
  return crypto
    .createHash("sha256")
    .update(value.trim().toLowerCase())
    .digest("hex");
}

async function saveItem(src, item, stats) {
  const { title, desc = "", link, isoDate } = item;

  if (!title || !link || !hasKeyword(`${title} ${desc}`)) {
    return;
  }

  const contentHash = makeHash(`${link}|${title}`);
  const collection =
    src.type === "vacancy" ? "ayurveda_vacancies" : "ayurveda_news";

  const duplicate = await db.collection(collection)
    .where("contentHash", "==", contentHash)
    .limit(1)
    .get();

  if (!duplicate.empty) return;

  const parsedDate = isoDate ? new Date(isoDate) : null;
  const validDate = parsedDate && !Number.isNaN(parsedDate.getTime());

  const base = {
    title: title.trim().slice(0, 220),
    sourceName: src.name,
    publishedAt: validDate
      ? admin.firestore.Timestamp.fromDate(parsedDate)
      : admin.firestore.FieldValue.serverTimestamp(),
    fetchedAt: admin.firestore.FieldValue.serverTimestamp(),
    status: "published",
    contentHash
  };

  if (src.type === "vacancy") {
    await db.collection("ayurveda_vacancies").add({
      ...base,
      organization: src.organization || src.name,
      qualification: src.qualification || "BAMS / AYUSH",
      location: src.location || "India",
      applicationUrl: link
    });

    stats.vacanciesAdded++;
  } else {
    await db.collection("ayurveda_news").add({
      ...base,
      description: desc.slice(0, 400),
      category: src.category || "Government",
      sourceUrl: link,
      language: src.language || "en"
    });

    stats.newsAdded++;
  }
}

async function fetchHtml(url) {
  let lastError;

  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const response = await axios.get(url, {
        timeout: REQUEST_TIMEOUT,
        headers: {
          "User-Agent": "Mozilla/5.0 AyurvedaAppBot/1.0"
        }
      });
      return response.data;
    } catch (error) {
      lastError = error;
      if (attempt < 2) {
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
    }
  }

  throw lastError;
}

async function processSource(src, stats) {
  try {
    if (!src.url) throw new Error("Source URL missing");

    if (src.method === "rss") {
      const feed = await rssParser.parseURL(src.url);

      for (const item of (feed.items || [])) {
        await saveItem(src, {
          title: (item.title || "").trim(),
          desc: (item.contentSnippet || item.content || "").trim(),
          link: (item.link || "").trim(),
          isoDate: item.isoDate
        }, stats);
      }

      console.log(`RSS checked: ${src.name}`);
      return;
    }

    if (src.method === "html" && src.selector) {
      const html = await fetchHtml(src.url);
      const $ = cheerio.load(html);
      const items = [];

      $(src.selector).each((_, element) => {
        const node = $(element);
        const anchor = node.is("a") ? node : node.find("a").first();

        const title = node.text().replace(/\s+/g, " ").trim();
        let link = (anchor.attr("href") || "").trim();

        if (link && !link.startsWith("http")) {
          link = new URL(link, src.url).toString();
        }

        if (title && link && /^https?:\/\//i.test(link)) {
          items.push({ title, desc: title, link });
        }
      });

      const uniqueItems = [
        ...new Map(items.map(item => [item.link, item])).values()
      ];

      for (const item of uniqueItems.slice(0, MAX_HTML_ITEMS)) {
        await saveItem(src, item, stats);
      }

      console.log(`HTML checked: ${src.name}`);
      return;
    }

    throw new Error(`Unsupported method: ${src.method}`);
  } catch (error) {
    stats.errors.push({
      source: src.name || "Unknown",
      message: error.message
    });

    console.error(`Source failed: ${src.name}`, error.message);
  }
}

async function processInBatches(sources, stats) {
  for (let i = 0; i < sources.length; i += CONCURRENCY) {
    const batch = sources.slice(i, i + CONCURRENCY);

    await Promise.all(
      batch.map(source => processSource(source, stats))
    );

    console.log(
      `Processed ${Math.min(i + CONCURRENCY, sources.length)} / ${sources.length} sources`
    );
  }
}

async function markExpiredVacancies(stats) {
  const now = admin.firestore.Timestamp.now();

  const snapshot = await db.collection("ayurveda_vacancies")
    .where("status", "==", "published")
    .where("lastDate", "<", now)
    .get();

  if (snapshot.empty) return;

  for (let i = 0; i < snapshot.docs.length; i += 450) {
    const batch = db.batch();
    const chunk = snapshot.docs.slice(i, i + 450);

    for (const doc of chunk) {
      batch.update(doc.ref, { status: "expired" });
      stats.expiredMarked++;
    }

    await batch.commit();
  }
}

async function run() {
  const startTime = Date.now();

  const settings = await db
    .collection("bot_settings")
    .doc("config")
    .get();

  if (settings.exists && settings.data().enabled === false) {
    console.log("Bot is paused by Admin.");
    return;
  }

  const stats = {
    sourcesChecked: 0,
    newsAdded: 0,
    vacanciesAdded: 0,
    expiredMarked: 0,
    errors: []
  };

  const sourcesSnapshot = await db.collection("bot_sources")
    .where("enabled", "==", true)
    .get();

  const sources = sourcesSnapshot.docs.map(doc => ({
    id: doc.id,
    ...doc.data()
  }));

  stats.sourcesChecked = sources.length;

  console.log(`Starting bot with ${sources.length} enabled sources`);

  await processInBatches(sources, stats);
  await markExpiredVacancies(stats);

  stats.durationSeconds = Math.round((Date.now() - startTime) / 1000);

  await db.collection("bot_logs").add({
    runAt: admin.firestore.FieldValue.serverTimestamp(),
    ...stats
  });

  console.log("Bot run complete:", stats);
}

run().catch(error => {
  console.error("Fatal bot error:", error);
  process.exit(1);
});
