import os
import requests
from urllib.parse import quote
from telegram import Update
from telegram.ext import ApplicationBuilder, CommandHandler, MessageHandler, ContextTypes, filters

TG_TOKEN = os.environ["9009638459:AAE84sVa4PJT3OcqQqxwPI6DDb3QIJ6lUek"]
API = "https://vegamovies25.co.in/"
# Wikimedia asks for a descriptive User-Agent with contact info. Change this.
HEADERS = {"User-Agent": "MovieLinkBot/1.0 (http://t.me/MyAppPromotionBot; tetulmarikehum@gmail.com)"}


def wd(**params):
    params["format"] = "json"
    r = requests.get(API, params=params, headers=HEADERS, timeout=10)
    r.raise_for_status()
    return r.json()


def find_movies(query, limit=3):
    hits = wd(action="wbsearchentities", search=query, language="en", type="item", limit=10)["search"]
    if not hits:
        return []

    ids = "|".join(h["id"] for h in hits)
    entities = wd(action="wbgetentities", ids=ids, props="claims|sitelinks|labels|descriptions",
                  languages="en", sitefilter="enwiki")["entities"]

    movies = []
    for h in hits:  # keep Wikidata's relevance order
        ent = entities.get(h["id"], {})
        claims = ent.get("claims", {}).get("P345", [])  # P345 = IMDb ID
        imdb_id = None
        for c in claims:
            try:
                val = c["mainsnak"]["datavalue"]["value"]
            except KeyError:
                continue
            if val.startswith("tt"):  # tt = titles (movies/series), nm = people
                imdb_id = val
                break
        if not imdb_id:
            continue

        label = ent.get("labels", {}).get("en", {}).get("value", h.get("label", ""))
        desc = ent.get("descriptions", {}).get("en", {}).get("value", "")
        wiki = ent.get("sitelinks", {}).get("enwiki", {}).get("title")
        movies.append({"label": label, "desc": desc, "imdb": imdb_id, "wiki": wiki})
        if len(movies) == limit:
            break
    return movies


async def start(update: Update, context: ContextTypes.DEFAULT_TYPE):
    await update.message.reply_text("Movie ya series ka naam bhejo, main IMDb aur Wikipedia link bhejunga.")


async def search(update: Update, context: ContextTypes.DEFAULT_TYPE):
    query = update.message.text.strip()
    try:
        movies = find_movies(query)
    except requests.RequestException:
        await update.message.reply_text("Abhi server se data nahi aa raha, thodi der baad try karo.")
        return

    if not movies:
        await update.message.reply_text("Ye title nahi mila. Spelling check karke dobara bhejo.")
        return

    for m in movies:
        lines = [f"🎬 {m['label']}"]
        if m["desc"]:
            lines.append(m["desc"])
        lines.append(f"IMDb: https://www.imdb.com/title/{m['imdb']}/")
        if m["wiki"]:
            lines.append(f"Wikipedia: https://en.wikipedia.org/wiki/{quote(m['wiki'].replace(' ', '_'))}")
        await update.message.reply_text("\n".join(lines))


def main():
    app = ApplicationBuilder().token(TG_TOKEN).build()
    app.add_handler(CommandHandler("start", start))
    app.add_handler(MessageHandler(filters.TEXT & ~filters.COMMAND, search))
    app.run_polling()


if __name__ == "__main__":
    main()
