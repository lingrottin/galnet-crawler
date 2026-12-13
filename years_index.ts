import { parseHTML } from "linkedom";
import { writeFile, mkdir } from "node:fs/promises";

const USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36";
const ED_BASE_URL = new URL("https://www.elitedangerous.com/");
const GALNET_BASE_URL = new URL("/news/galnet?sort=asc", ED_BASE_URL);

// 3300 news is not available on the website
const BEGINNING_YEAR = 3301;
const CURRENT_YEAR = new Date().getUTCFullYear() + (3300 - 2014);

for (let yr = BEGINNING_YEAR; yr <= CURRENT_YEAR; yr++) {
  console.log("Fetching year", yr);

  const url = GALNET_BASE_URL;
  url.searchParams.set("from", `${yr}-01-01`);
  url.searchParams.set("to", `${yr}-12-31`);
  const resp = await fetch(url, { headers: { "User-Agent": USER_AGENT } });

  console.log(`Year ${yr} status ${resp.status}`);

  const data = await resp.text();
  const { document } = parseHTML(data);
  const articles = document.querySelectorAll("div.c-galnet-listing__articles>ul>li>article");
  const res = [];

  for (const article of articles) {
    const title = (
      article.querySelector("div.c-galnet-listing__item-content>h2") as HTMLHeadingElement
    ).innerText;

    let banner = null;
    const banner_elem = article.querySelector(
      "a.c-galnet-listing__item-media figure img",
    ) as HTMLImageElement | null;
    if (banner_elem !== null) banner = banner_elem.src;

    const date = Date.parse(
      (article.querySelector("div.c-galnet-listing__item-content>time") as HTMLTimeElement)
        .dateTime,
    );
    const article_url = new URL(
      (article.querySelector("div.c-galnet-listing__item-content>h2>a") as HTMLAnchorElement).href,
      ED_BASE_URL,
    ).toString();

    res.push({ title, date, banner, article_url });
  }

  console.log(
    `Parsed ${res.length} ${res.length === 1 ? "entry" : "entries"} for year ${yr}, writing to file...`,
  );

  await mkdir("./results", { recursive: true });
  await writeFile(`./results/${yr}.json`, JSON.stringify(res), "utf-8");
}
