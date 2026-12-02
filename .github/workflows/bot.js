const admin = require("firebase-admin");
const crypto = require("crypto");
const Parser = require("rss-parser");
const axios = require("axios");
const cheerio = require("cheerio");

const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
admin.initializeApp({ credential: admin.credential.cert(serviceAccount) });

const db = admin.firestore();
const rssParser = new Parser({ timeout: 15000 });

const KEYWORDS = [
  "ayurveda", "ayurvedic", "ayush", "bams", "ccras", "ncism",
  "medical officer", "amo", "aiapget", "panchakarma", "nia jaipur",
  "itra", "rasashastra", "dravyaguna", "kayachikitsa", "shalya"
];

function hasKeyword(text = "") {
  const lower = text.toLowerCase();
  return KEYWORDS.some((kw) => lower.includes(kw));
}

function makeHash(str) {
  return crypto.createHash("sha256").update(str.trim().toLowerCase()).digest("hex");
}

async function saveItem(src, { title, desc, link, isoDate }) {
  if (!title || !link || !hasKeyword(`${title} ${desc}`)) return false;

  const contentHash = makeHash(`${link}|${title}`);
  const col = src.type === "vacancy" ? "ayurveda_vacancies" : "ayurveda_news";
  const dup = await db.collection(col).where("contentHash", "==", contentHash).limit(1).get();
  if (!dup.empty) return false;

  const base = {
    title: title.slice(0, 220),
    sourceName: src.name,
    publishedAt: isoDate
      ? admin.firestore.Timestamp.fromDate(new Date(isoDate))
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
    return "vacancy";
  } else {
    await db.collection("ayurveda_news").add({
      ...base,
      description: (desc || "").slice(0, 400),
      category: src.category || "Government",
      sourceUrl: link,
      language: src.language || "en"
    });
    return "news";
  }
}

async function run() {
  const settings = await db.collection("bot_settings").doc("config").get();
  if (settings.exists && settings.data().enabled === false) {
    console.log("Bot is paused by Admin.");
    return;
  }

  const stats = { newsAdded: 0, vacanciesAdded: 0, expiredMarked: 0, errors: [] };
  const sourcesSnap = await db.collection("bot_sources").where("enabled", "==", true).get();

  for (const srcDoc of sourcesSnap.docs) {
    const src = srcDoc.data();
    try {
      if (src.method === "rss") {
        const feed = await rssParser.parseURL(src.url);
        for (const item of feed.items || []) {
          const res = await saveItem(src, {
            title: (item.title || "").trim(),
            desc: (item.contentSnippet || item.content || "").trim(),
            link: (item.link || "").trim(),
            isoDate: item.isoDate
          });
          if (res === "news") stats.newsAdded++;
          if (res === "vacancy") stats.vacanciesAdded++;
        }
      } else if (src.method === "html" && src.selector) {
        const { data: html } = await axios.get(src.url, {
          timeout: 15000,
          headers: { "User-Agent": "AyurvedaAppBot/1.0 (+official-updates)" }
        });
        const $ = cheerio.load(html);
        const items = [];
        $(src.selector).each((_, el) => {
          const a = $(el).is("a") ? $(el) : $(el).find("a").first();
          const title = $(el).text().replace(/\s+/g, " ").trim();
          let href = (a.attr("href") || "").trim();
          if (href && !href.startsWith("http")) {
            href = new URL(href, src.url).toString();
          }
          if (title && href) items.push({ title, desc: title, link: href });
        });
        for (const it of items.slice(0, 30)) {
          const res = await saveItem(src, it);
          if (res === "news") stats.newsAdded++;
          if (res === "vacancy") stats.vacanciesAdded++;
        }
      }
    } catch (err) {
      stats.errors.push(`${src.name}: ${err.message}`);
    }
  }

  const now = admin.firestore.Timestamp.now();
  const expired = await db.collection("ayurveda_vacancies")
    .where("status", "==", "published")
    .where("lastDate", "<", now)
    .get();

  if (!expired.empty) {
    const batch = db.batch();
    expired.docs.forEach((d) => {
      batch.update(d.ref, { status: "expired" });
      stats.expiredMarked++;
    });
    await batch.commit();
  }

  await db.collection("bot_logs").add({
    runAt: admin.firestore.FieldValue.serverTimestamp(),
    ...stats
  });
  console.log("Run complete:", stats);
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
