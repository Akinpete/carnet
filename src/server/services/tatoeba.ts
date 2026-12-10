// Tatoeba's public API (M7): short French sentences recorded by native
// speakers. Each recording carries its own licence; only open ones (CC0,
// CC BY, CC BY-SA) are kept, never NC or ND. Plain fetch, no platform API.
import type { ClipSource, FoundClip } from "../ctx.ts";

const API = "https://api.tatoeba.org/v1";
/** Tatoeba turns away requests with no User-Agent. Generic on purpose: nothing about the learner. */
const HEADERS = { "user-agent": "Carnet/1.0 (French practice; open-source)" };
const SEARCH_LIMIT = 10;
const KEEP = 4;

/** CC0, CC BY and CC BY-SA in any version; nothing non-commercial or no-derivatives, nothing unlicensed. */
export const isOpenLicence = (licence: string) => /^(CC0|CC BY)\b/i.test(licence.trim()) && !/\b(NC|ND)\b/i.test(licence);

type SentenceList = {
  data?: {
    id: number;
    text: string;
    audios?: { id: number; author: string | null; license: string | null; attribution_url: string | null; download_url: string }[];
  }[];
};

async function getJson<T>(url: string, timeoutMs = 8_000): Promise<T> {
  const res = await fetch(url, { headers: { ...HEADERS, accept: "application/json" }, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`tatoeba ${res.status}`);
  return (await res.json()) as T;
}

export function tatoebaClips(): ClipSource {
  return {
    name: "tatoeba",
    // One request per word, audio details included: Tatoeba answers bursts with 429.
    async search(term) {
      const q = encodeURIComponent(term);
      const list = await getJson<SentenceList>(`${API}/sentences?lang=fra&q=${q}&has_audio=yes&sort=words&limit=${SEARCH_LIMIT}&showtrans=none&include=audios`);
      const out: FoundClip[] = [];
      for (const s of list.data ?? []) {
        const audio = (s.audios ?? []).find((a) => a.license && isOpenLicence(a.license));
        if (!audio) continue;
        out.push({
          sentenceId: String(s.id),
          text: s.text,
          audioId: String(audio.id),
          licence: audio.license!,
          author: audio.author ?? "unknown",
          attributionUrl: audio.attribution_url,
          // The documented path: the download_url the API returns (/audio/, singular) answers 404.
          downloadUrl: `${API}/audios/${audio.id}/file`,
        });
        if (out.length >= KEEP) break;
      }
      return out;
    },
    async audio(url) {
      if (!url.startsWith("https://api.tatoeba.org/")) throw new Error("not a Tatoeba audio url");
      const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error(`tatoeba audio ${res.status}`);
      return { bytes: await res.arrayBuffer(), contentType: res.headers.get("content-type") ?? "audio/mpeg" };
    },
  };
}
