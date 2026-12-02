const admin = require("firebase-admin");
const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
admin.initializeApp({ credential: admin.credential.cert(serviceAccount) });
const db = admin.firestore();

async function seed() {
  await db.collection("bot_settings").doc("config").set({
    enabled: true,
    updatedAt: admin.firestore.FieldValue.serverTimestamp()
  }, { merge: true });

  const sources = [
    {
      id: "pib_ayush_rss",
      name: "PIB - Ministry of AYUSH",
      type: "news",
      method: "rss",
      url: "https://pib.gov.in/RssMain.aspx?ModId=6&Lang=1&Regid=3",
      category: "Government",
      language: "en",
      enabled: true
    },
    {
      id: "ccras_news",
      name: "CCRAS Research",
      type: "news",
      method: "html",
      url: "https://ccras.nic.in/",
      selector: "a[href*='news'], a[href*='notice'], .news-list a",
      category: "Research",
      language: "en",
      enabled: true
    },
    {
      id: "upsc_vacancies",
      name: "UPSC Recruitment",
      type: "vacancy",
      method: "html",
      url: "https://upsc.gov.in/whats-new",
      selector: ".views-row a",
      organization: "UPSC",
      qualification: "BAMS / MD Ayurveda",
      location: "India",
      enabled: true
    },
    {
      id: "bpsc_vacancies",
      name: "BPSC Notices",
      type: "vacancy",
      method: "html",
      url: "https://bpsc.bih.nic.in/",
      selector: "table a",
      organization: "BPSC",
      qualification: "BAMS",
      location: "Bihar, India",
      enabled: true
    }
  ];

  for (const s of sources) {
    const { id, ...data } = s;
    await db.collection("bot_sources").doc(id).set(data, { merge: true });
  }
  console.log("Seeded bot_settings/config and 4 official bot_sources.");
}

seed().catch((e) => {
  console.error(e);
  process.exit(1);
});
