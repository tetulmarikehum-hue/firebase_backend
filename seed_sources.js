
const admin = require("firebase-admin");

const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT;

if (!serviceAccountJson) {
  throw new Error("Missing FIREBASE_SERVICE_ACCOUNT GitHub Secret");
}

admin.initializeApp({
  credential: admin.credential.cert(JSON.parse(serviceAccountJson))
});

const db = admin.firestore();

// All 29 State PSCs with unique document IDs (fixed duplicate "appsc" collision).
const pscSources = [
  ["ap_psc", "Andhra Pradesh PSC", "https://psc.ap.gov.in/", "Andhra Pradesh"],
  ["arunachal_psc", "Arunachal Pradesh PSC", "https://appsc.gov.in/", "Arunachal Pradesh"],
  ["apsc", "Assam PSC", "https://apsc.nic.in/", "Assam"],
  ["bpsc_vacancies", "Bihar PSC", "https://bpsc.bihar.gov.in/", "Bihar"],
  ["cgpsc", "Chhattisgarh PSC", "https://psc.cg.gov.in/", "Chhattisgarh"],
  ["gpsc_goa", "Goa PSC", "https://gpsc.goa.gov.in/", "Goa"],
  ["gpsc_gujarat", "Gujarat PSC", "https://gpsc.gujarat.gov.in/", "Gujarat"],
  ["hpsc", "Haryana PSC", "https://hpsc.gov.in/", "Haryana"],
  ["hppsc", "Himachal Pradesh PSC", "https://hppsc.hp.gov.in/", "Himachal Pradesh"],
  ["jkpsc", "Jammu and Kashmir PSC", "https://jkpsc.nic.in/", "Jammu and Kashmir"],
  ["jpsc", "Jharkhand PSC", "https://www.jpsc.gov.in/", "Jharkhand"],
  ["kpsc", "Karnataka PSC", "https://kpsc.kar.nic.in/", "Karnataka"],
  ["keralapsc", "Kerala PSC", "https://www.keralapsc.gov.in/", "Kerala"],
  ["mppsc", "Madhya Pradesh PSC", "https://mppsc.mp.gov.in/", "Madhya Pradesh"],
  ["mpsc_maharashtra", "Maharashtra PSC", "https://mpsc.gov.in/", "Maharashtra"],
  ["mpsc_manipur", "Manipur PSC", "https://mpscmanipur.gov.in/", "Manipur"],
  ["mpsc_meghalaya", "Meghalaya PSC", "https://mpsc.meghalaya.gov.in/", "Meghalaya"],
  ["mpsc_mizoram", "Mizoram PSC", "https://mpsc.mizoram.gov.in/", "Mizoram"],
  ["npsc", "Nagaland PSC", "https://npsc.nagaland.gov.in/", "Nagaland"],
  ["opsc", "Odisha PSC", "https://www.opsc.gov.in/", "Odisha"],
  ["ppsc", "Punjab PSC", "https://www.ppsc.gov.in/", "Punjab"],
  ["rpsc", "Rajasthan PSC", "https://rpsc.rajasthan.gov.in/", "Rajasthan"],
  ["spsc", "Sikkim PSC", "https://spsc.sikkim.gov.in/", "Sikkim"],
  ["tnpsc", "Tamil Nadu PSC", "https://www.tnpsc.gov.in/", "Tamil Nadu"],
  ["tgpsc", "Telangana PSC", "https://www.tgpsc.gov.in/", "Telangana"],
  ["tpsc", "Tripura PSC", "https://tpsc.tripura.gov.in/", "Tripura"],
  ["uppsc", "Uttar Pradesh PSC", "https://uppsc.up.nic.in/", "Uttar Pradesh"],
  ["ukpsc", "Uttarakhand PSC", "https://psc.uk.gov.in/", "Uttarakhand"],
  ["pscwb", "West Bengal PSC", "https://pscwbapplication.in/", "West Bengal"]
].map(([id, name, url, location]) => ({
  id,
  name,
  type: "vacancy",
  method: "html",
  url,
  selector: "a[href]",
  organization: name,
  qualification: "BAMS / BUMS / BSMS / AYUSH",
  location: `${location}, India`,
  category: "State PSC Recruitment",
  language: "en",
  enabled: true
}));

// Central government AYUSH organisations and institutions (trustedAyush = true).
const ayushInstitutions = [
  ["ministry_ayush", "Ministry of AYUSH", "https://ayush.gov.in/"],
  ["ccras_news", "Central Council for Research in Ayurvedic Sciences", "https://ccras.nic.in/"],
  ["ccryn", "Central Council for Research in Yoga and Naturopathy", "https://ccryn.gov.in/"],
  ["ccrum", "Central Council for Research in Unani Medicine", "https://ccrum.res.in/"],
  ["ccrs", "Central Council for Research in Siddha", "https://siddhacouncil.com/"],
  ["ccrh", "Central Council for Research in Homoeopathy", "https://ccrhindia.nic.in/"],
  ["ncism", "National Commission for Indian System of Medicine", "https://ncismindia.org/"],
  ["nch", "National Commission for Homoeopathy", "https://nch.org.in/"],
  ["pcimh", "Pharmacopoeia Commission for Indian Medicine and Homoeopathy", "https://pcimh.gov.in/"],
  ["nia", "National Institute of Ayurveda Jaipur", "https://nia.nic.in/"],
  ["aiia", "All India Institute of Ayurveda", "https://aiia.gov.in/"],
  ["itra", "Institute of Teaching and Research in Ayurveda", "https://itra.ac.in/"],
  ["neiah", "North Eastern Institute of Ayurveda and Homoeopathy", "https://neiah.nic.in/"],
  ["neiafmr", "North Eastern Institute of Ayurveda and Folk Medicine Research", "https://neiafmr.org.in/"],
  ["rav", "Rashtriya Ayurveda Vidyapeeth", "https://ravdelhi.nic.in/"],
  ["mdniy", "Morarji Desai National Institute of Yoga", "https://yogamdniy.nic.in/"],
  ["nin", "National Institute of Naturopathy", "https://ninpune.ayush.gov.in/"],
  ["nium", "National Institute of Unani Medicine", "https://nium.in/"],
  ["nis", "National Institute of Siddha", "https://nischennai.org/"],
  ["nisr", "National Institute of Sowa Rigpa", "https://sowarigpainstitute.in/"],
  ["nih", "National Institute of Homoeopathy", "https://nih.nic.in/"],
  ["impcl", "Indian Medicines Pharmaceutical Corporation Limited", "https://impclmohan.nic.in/"]
].map(([id, name, url]) => ({
  id,
  name,
  type: "news",
  method: "html",
  url,
  selector: "a[href]",
  category: "Government AYUSH Institution",
  trustedAyush: true,
  language: "en",
  enabled: true
}));

// Central RSS, UPSC, Research, Counseling & Entrance Exam portals.
const existingSources = [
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
    id: "upsc_vacancies",
    name: "UPSC Recruitment",
    type: "vacancy",
    method: "html",
    url: "https://upsc.gov.in/whats-new",
    selector: ".views-row a",
    organization: "UPSC",
    qualification: "BAMS / AYUSH",
    location: "India",
    enabled: true
  },
  {
    id: "ccras_institutes_directory",
    name: "CCRAS - All Research Institutes Directory",
    type: "news",
    method: "html",
    url: "https://ccras.nic.in/institutions/",
    selector: "a[href]",
    category: "Ayurveda Research",
    trustedAyush: true,
    language: "en",
    enabled: true
  },
  {
    id: "aaccc_counseling",
    name: "AACCC - AYUSH UG & PG Counseling",
    type: "news",
    method: "html",
    url: "https://aaccc.gov.in/",
    selector: "a[href]",
    category: "Counseling & Admissions",
    trustedAyush: true,
    language: "en",
    enabled: true
  },
  {
    id: "nta_aiapget",
    name: "NTA - AIAPGET PG Entrance Exam",
    type: "news",
    method: "html",
    url: "https://exams.nta.nic.in/aiapget/",
    selector: "a[href]",
    category: "Entrance Exam",
    trustedAyush: true,
    language: "en",
    enabled: true
  }
];

const allSources = [
  ...existingSources,
  ...pscSources,
  ...ayushInstitutions
];

async function seed() {
  await db.collection("bot_settings").doc("config").set({
    enabled: true,
    updatedAt: admin.firestore.FieldValue.serverTimestamp()
  }, { merge: true });

  // Clean up old duplicate "appsc" doc if present so AP PSC doesn't collide
  await db.collection("bot_sources").doc("appsc").delete().catch(() => {});

  let added = 0;

  for (const source of allSources) {
    const { id, ...data } = source;
    await db.collection("bot_sources").doc(id).set(data, { merge: true });
    added++;
    console.log(`Saved: ${source.name}`);
  }

  console.log("--------------------------------");
  console.log("AYUSH BOT SOURCE SEED COMPLETED");
  console.log(`Total configured records: ${added}`);
  console.log(`State PSC records: ${pscSources.length}`);
  console.log(`Central AYUSH records: ${ayushInstitutions.length}`);
  console.log("--------------------------------");
}

seed().catch(error => {
  console.error("Seed failed:", error);
  process.exit(1);
});
