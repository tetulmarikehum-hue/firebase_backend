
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
  headers: {
    "User-Agent": "AyurvedaAppBot/2.0"
  }
});

const CONCURRENCY = 5;
const DETAIL_CONCURRENCY = 3;
const MAX_HTML_ITEMS = 30;
const MAX_VACANCY_DETAILS = 12;
const REQUEST_TIMEOUT = 15000;

// News ke liye relevant Ayurveda keywords
const NEWS_KEYWORDS = [
  "ayurveda",
  "ayurvedic",
  "ayush",
  "bams",
  "bhms",
  "bums",
  "bsms",
  "bnys",
  "ccras",
  "ccryn",
  "ccrum",
  "ccrh",
  "ncism",
  "nch",
  "panchakarma",
  "rasashastra",
  "dravyaguna",
  "kayachikitsa",
  "shalya",
  "aiapget",
  "siddha",
  "unani",
  "homoeopathy",
  "yoga naturopathy"
];

// Vacancy ke liye strong indicators
const VACANCY_KEYWORDS =
  /\b(recruitment|vacanc(?:y|ies)|walk[\s-]?in|career|apply online|application invited|applications are invited|appointment|engagement|hiring|advertisement|advt\.?|selection process|medical officer|research fellow|project fellow|staff nurse|resident|professor|lecturer|consultant|job opening|posts? are invited)\b/i;

// HTML links me possible vacancy indicators
const CANDIDATE_KEYWORDS =
  /\b(recruitment|vacanc(?:y|ies)|walk[\s-]?in|career|apply|application|appointment|engagement|hiring|advertisement|advt|notification|medical officer|research fellow|project fellow|staff nurse|resident|professor|lecturer|consultant|job|posts?)\b/i;

// Actual qualification evidence
const QUALIFICATIONS = [
  {
    label: "BAMS",
    regex: /\bB\.?\s*A\.?\s*M\.?\s*S\.?\b|Bachelor\s+of\s+Ayurvedic\s+Medicine\s+and\s+Surgery/i
  },
  {
    label: "BHMS",
    regex: /\bB\.?\s*H\.?\s*M\.?\s*S\.?\b|Bachelor\s+of\s+Homoeopathic\s+Medicine/i
  },
  {
    label: "BUMS",
    regex: /\bB\.?\s*U\.?\s*M\.?\s*S\.?\b|Bachelor\s+of\s+Unani\s+Medicine/i
  },
  {
    label: "BSMS",
    regex: /\bB\.?\s*S\.?\s*M\.?\s*S\.?\b|Bachelor\s+of\s+ Siddha\s+Medicine/i
  },
  {
    label: "BNYS",
    regex: /\bB\.?\s*N\.?\s*Y\.?\s*S\.?\b|Bachelor\s+of\s+Naturopathy/i
  },
  {
    label: "MD/MS Ayurveda",
    regex: /\bM\.?\s*D\.?\s*\/?\s*M\.?\s*S\.?\s*(?:Ayurveda)?\b|MD\s+Ayurveda|MS\s+Ayurveda/i
  },
  {
    label: "AYUSH",
    regex: /\bAYUSH\s+(?:graduate|graduates|doctor|doctors|medical officer|practitioner|candidates?)\b/i
  }
];

function cleanText(value = "") {
  return String(value)
    .replace(/\s+/g, " ")
    .trim();
}

function makeHash(value) {
  return crypto
    .createHash("sha256")
    .update(value.trim().toLowerCase())
    .digest("hex");
}

function isAyurvedaRelevant(value = "") {
  const lower = value.toLowerCase();
  return NEWS_KEYWORDS.some(keyword => lower.includes(keyword));
}

function hasVacancyEvidence(value = "") {
  return VACANCY_KEYWORDS.test(value);
}

function isVacancyCandidate(value = "") {
  return CANDIDATE_KEYWORDS.test(value);
}

function extractQualifications(value = "") {
  const found = [];

  for (const item of QUALIFICATIONS) {
    if (item.regex.test(value)) {
      found.push(item.label);
    }
  }

  return [...new Set(found)];
}

function isGenericTitle(title = "") {
  return /^(click here|read more|more details|view details|download|notification|advertisement|view|apply here)$/i
    .test(cleanText(title));
}

function extractLastDate(value = "") {
  const marker =
    /(?:last date|closing date|last date for submission|date of closing|application deadline|apply before)[\s\S]{0,80}?(\d{1,2}[./-]\d{1,2}[./-]\d{2,4}|\d{4}-\d{2}-\d{2}|\d{1,2}\s+(?:January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\s*,?\s*\d{4})/i;

  const match = value.match(marker);

  if (!match) return null;

  const dateText = match[1].replace(/\./g, "/").trim();

  let day;
  let month;
  let year;

  if (/^\d{4}-\d{2}-\d{2}$/.test(dateText)) {
    [year, month, day] = dateText.split("-").map(Number);
  } else if (/^\d{1,2}[/-]\d{1,2}[/-]\d{2,4}$/.test(dateText)) {
    [day, month, year] = dateText.split(/[/-]/).map(Number);

    if (year < 100) {
      year += 2000;
    }
  } else {
    const parsed = new Date(dateText);

    if (Number.isNaN(parsed.getTime())) return null;

    day = parsed.getDate();
    month = parsed.getMonth() + 1;
    year = parsed.getFullYear();
  }

  if (
    !day || !month || !year ||
    month < 1 || month > 12 ||
    day < 1 || day > 31
  ) {
    return null;
  }

  const date = new Date(Date.UTC(year, month - 1, day, 23, 59, 59));

  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }

  return admin.firestore.Timestamp.fromDate(date);
}

async function fetchHtml(url) {
  const response = await axios.get(url, {
    timeout: REQUEST_TIMEOUT,
    maxContentLength: 2 * 1024 * 1024,
    headers: {
      "User-Agent": "Mozilla/5.0 AyurvedaAppBot/2.0"
    }
  });

  return response.data;
}

// Official notice page se details nikalna
async function fetchNoticeDetails(url) {
  try {
    if (/\.pdf(?:$|[?#])/i.test(url)) {
      return {
        text: "",
        heading: "",
        pdf: true
      };
    }

    const response = await axios.get(url, {
      timeout: REQUEST_TIMEOUT,
      maxContentLength: 2 * 1024 * 1024,
      responseType: "text",
      headers: {
        "User-Agent": "Mozilla/5.0 AyurvedaAppBot/2.0"
      }
    });

    const contentType = response.headers["content-type"] || "";

    if (contentType.toLowerCase().includes("pdf")) {
      return {
        text: "",
        heading: "",
        pdf: true
      };
    }

    const $ = cheerio.load(response.data);

    $(
      "script, style, noscript, svg, nav, footer, header, iframe"
    ).remove();

    const heading = cleanText(
      $("h1").first().text() ||
      $("title").first().text()
    );

    const text = cleanText(
      $("body").text()
    ).slice(0, 20000);

    return {
      text,
      heading,
      pdf: false
    };
  } catch (error) {
    console.log(
      `Notice page could not be verified: ${url} - ${error.message}`
    );

    return {
      text: "",
      heading: "",
      pdf: false
    };
  }
}

async function alreadyExists(collection, contentHash) {
  const docRef = db.collection(collection).doc(contentHash);
  const existing = await docRef.get();

  if (existing.exists) return true;

  // Purane records me hash field check karna
  const oldRecord = await db.collection(collection)
    .where("contentHash", "==", contentHash)
    .limit(1)
    .get();

  return !oldRecord.empty;
}

async function saveNews(src, item, stats) {
  const title = cleanText(item.title);
  const desc = cleanText(item.desc);
  const link = cleanText(item.link);

  if (!title || !link) return;

  if (!isAyurvedaRelevant(`${title} ${desc}`)) {
    return;
  }

  const contentHash = makeHash(`${link}|${title}`);

  if (await alreadyExists("ayurveda_news", contentHash)) {
    return;
  }

  const parsedDate = item.isoDate
    ? new Date(item.isoDate)
    : null;

  const validDate =
    parsedDate && !Number.isNaN(parsedDate.getTime());

  const data = {
    title: title.slice(0, 220),
    description: desc.slice(0, 600),
    sourceName: src.name,
    category: src.category || "Government",
    sourceUrl: link,
    language: src.language || "en",
    publishedAt: validDate
      ? admin.firestore.Timestamp.fromDate(parsedDate)
      : admin.firestore.FieldValue.serverTimestamp(),
    fetchedAt: admin.firestore.FieldValue.serverTimestamp(),
    status: "published",
    contentHash
  };

  try {
    await db.collection("ayurveda_news")
      .doc(contentHash)
      .create(data);

    stats.newsAdded++;
  } catch (error) {
    if (error.code !== 6 && error.code !== "already-exists") {
      throw error;
    }
  }
}

async function saveVacancy(src, item, stats) {
  const link = cleanText(item.link);
  let title = cleanText(item.title);
  const listingText = cleanText(item.desc);

  if (!link || !title) return;

  if (!isVacancyCandidate(`${title} ${link} ${listingText}`)) {
    stats.vacanciesSkippedUnverified++;
    return;
  }

  // Listing me eligibility na mile to actual notice page check karo
  let notice = {
    text: "",
    heading: "",
    pdf: false
  };

  let combinedText = `${title} ${listingText}`;

  let qualifications = extractQualifications(combinedText);
  let vacancyConfirmed = hasVacancyEvidence(combinedText);

  if (!qualifications.length || !vacancyConfirmed) {
    notice = await fetchNoticeDetails(link);

    combinedText = cleanText(
      `${combinedText} ${notice.heading} ${notice.text}`
    );

    qualifications = extractQualifications(combinedText);
    vacancyConfirmed = hasVacancyEvidence(combinedText);
  }

  // PDF ya inaccessible page se eligibility confirm nahi hui
  if (!vacancyConfirmed || qualifications.length === 0) {
    stats.vacanciesSkippedUnverified++;

    console.log(
      `Vacancy skipped: eligibility not confirmed - ${title}`
    );

    return;
  }

  if (isGenericTitle(title) && notice.heading) {
    title = notice.heading;
  }

  const contentHash = makeHash(`${link}|${title}`);

  if (await alreadyExists("ayurveda_vacancies", contentHash)) {
    return;
  }

  const isAyushPost =
    /\b(ayush|ayurveda|ayurvedic|siddha|unani|homoeopathy|naturopathy|yoga)\b/i
      .test(`${title} ${listingText} ${notice.heading}`);

  const data = {
    title: title.slice(0, 220),
    organization: src.organization || src.name,
    sourceName: src.name,
    qualification: qualifications.join(" / "),
    eligibilityEvidence: qualifications,
    verificationStatus: "confirmed",
    vacancyCategory: isAyushPost
      ? "AYUSH"
      : "GENERAL_MEDICAL",
    location: src.location || "India",
    applicationUrl: link,
    noticeUrl: link,
    description: combinedText.slice(0, 1000),
    publishedAt: item.isoDate &&
      !Number.isNaN(new Date(item.isoDate).getTime())
      ? admin.firestore.Timestamp.fromDate(new Date(item.isoDate))
      : admin.firestore.FieldValue.serverTimestamp(),
    fetchedAt: admin.firestore.FieldValue.serverTimestamp(),
    status: "published",
    contentHash
  };

  const lastDate = extractLastDate(combinedText);

  if (lastDate) {
    data.lastDate = lastDate;
  }

  try {
    await db.collection("ayurveda_vacancies")
      .doc(contentHash)
      .create(data);

    stats.vacanciesAdded++;

    console.log(
      `Confirmed vacancy saved: ${title} (${qualifications.join(", ")})`
    );
  } catch (error) {
    if (error.code !== 6 && error.code !== "already-exists") {
      throw error;
    }
  }
}

async function saveItem(src, item, stats) {
  if (src.type === "vacancy") {
    await saveVacancy(src, item, stats);
  } else {
    await saveNews(src, item, stats);
  }
}

async function processSource(src, stats) {
  try {
    if (!src.url) {
      throw new Error("Source URL missing");
    }

    if (src.method === "rss") {
      const feed = await rssParser.parseURL(src.url);

      for (const item of feed.items || []) {
        await saveItem(src, {
          title: cleanText(item.title),
          desc: cleanText(
            item.contentSnippet || item.content || item.summary || ""
          ),
          link: cleanText(item.link),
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
        const anchor = node.is("a")
          ? node
          : node.find("a").first();

        let title = cleanText(anchor.text());

        if (!title) {
          title = cleanText(node.text());
        }

        const parentText = cleanText(
          anchor.parent().text()
        );

        let link = cleanText(anchor.attr("href"));

        if (link && !link.startsWith("http")) {
          link = new URL(link, src.url).toString();
        }

        if (
          title &&
          link &&
          /^https?:\/\//i.test(link)
        ) {
          items.push({
            title,
            desc: parentText || title,
            link
          });
        }
      });

      const uniqueItems = [
        ...new Map(
          items.map(item => [item.link, item])
        ).values()
      ];

      if (src.type === "vacancy") {
        const candidates = uniqueItems
          .filter(item =>
            isVacancyCandidate(
              `${item.title} ${item.link} ${item.desc}`
            )
          )
          .slice(0, MAX_VACANCY_DETAILS);

        for (
          let i = 0;
          i < candidates.length;
          i += DETAIL_CONCURRENCY
        ) {
          const batch = candidates.slice(
            i,
            i + DETAIL_CONCURRENCY
          );

          await Promise.all(
            batch.map(item => saveItem(src, item, stats))
          );
        }
      } else {
        for (const item of uniqueItems.slice(0, MAX_HTML_ITEMS)) {
          await saveItem(src, item, stats);
        }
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

    console.error(
      `Source failed: ${src.name}`,
      error.message
    );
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
  try {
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
        batch.update(doc.ref, {
          status: "expired"
        });

        stats.expiredMarked++;
      }

      await batch.commit();
    }
  } catch (error) {
    stats.errors.push({
      source: "Expired vacancy checker",
      message: error.message
    });

    console.error(
      "Expired vacancy check failed:",
      error.message
    );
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
    vacanciesSkippedUnverified: 0,
    expiredMarked: 0,
    errors: []
  };

  const sourcesSnapshot = await db
    .collection("bot_sources")
    .where("enabled", "==", true)
    .get();

  const sources = sourcesSnapshot.docs.map(doc => ({
    id: doc.id,
    ...doc.data()
  }));

  stats.sourcesChecked = sources.length;

  console.log(
    `Starting bot with ${sources.length} enabled sources`
  );

  await processInBatches(sources, stats);
  await markExpiredVacancies(stats);

  stats.durationSeconds = Math.round(
    (Date.now() - startTime) / 1000
  );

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
