import { parseBuildingLedgerHubResponse } from "@/lib/building-ledger-response";

const text = (value: unknown) => String(value ?? "").trim();
function count(value: unknown): number | null {
  const raw = text(value);
  return /^\d+$/.test(raw) && Number.isSafeInteger(Number(raw)) ? Number(raw) : null;
}

// A missing field is not evidence of zero parking spaces.
export function parkingCountFromTitle(row: Record<string, unknown>): string {
  const total = count(row.totPkngCnt);
  if (total !== null) return String(total);
  const parts = ["indrMechUtcnt", "oudrMechUtcnt", "indrAutoUtcnt", "oudrAutoUtcnt"].map(key => count(row[key]));
  return parts.every(part => part !== null) ? String(parts.reduce<number>((sum, part) => sum + (part ?? 0), 0)) : "";
}

function baseAddress(address: string) {
  return address.replace(/(?:^|[\s,\/·+&])([A-Za-z0-9가-힣-]+)\s*호(?=$|[\s,\/·+&])/gu, " ")
    .replace(/(?:^|[\s,])([A-Za-z0-9가-힣-]+)\s*동(?=$|[\s,])/gu, " ")
    .replace(/(?:^|\s)\d+\s*층(?=$|\s)/gu, " ")
    .replace(/번지/gu, "").replace(/[\/·+&,]/g, " ").replace(/\s+/g, " ").trim();
}

// Read-only lookup using the same official title-register service as the admin tool.
// Cache successful upstream responses; never infer a number when the building is ambiguous.
export async function getCommercialTitleParking(address: string): Promise<string> {
  const kakaoKey = process.env.KAKAO_REST_API_KEY;
  const serviceKey = process.env.BUILDING_LEDGER_SERVICE_KEY;
  const query = baseAddress(address);
  if (!kakaoKey || !serviceKey || !/\d/.test(query)) return "";
  try {
    const geocode = await fetch("https://dapi.kakao.com/v2/local/search/address.json?query=" + encodeURIComponent(query), {
      headers: { Authorization: "KakaoAK " + kakaoKey }, next: { revalidate: 86400 }, signal: AbortSignal.timeout(4000)
    });
    if (!geocode.ok) return "";
    const data = await geocode.json() as { documents?: Array<{ address?: { b_code?: string; main_address_no?: string; sub_address_no?: string; mountain_yn?: string } }> };
    if (data.documents?.length !== 1) return "";
    const addr = data.documents[0]?.address;
    if (!addr?.b_code || !addr.main_address_no) return "";
    const rawKey = serviceKey.trim();
    let decodedKey = rawKey;
    try { if (rawKey.includes("%")) decodedKey = decodeURIComponent(rawKey); } catch {}
    const qs = new URLSearchParams({ serviceKey: decodedKey, sigunguCd: addr.b_code.slice(0,5), bjdongCd: addr.b_code.slice(5,10), platGbCd: addr.mountain_yn === "Y" ? "1" : "0", bun: addr.main_address_no.padStart(4,"0"), ji: (addr.sub_address_no || "0").padStart(4,"0"), numOfRows: "100", pageNo: "1", _type: "json" });
    const res = await fetch("https://apis.data.go.kr/1613000/BldRgstHubService/getBrTitleInfo?" + qs, {
      headers: { Accept: "application/json, application/xml;q=0.9, text/xml;q=0.8" }, next: { revalidate: 86400 }, signal: AbortSignal.timeout(5000)
    });
    if (!res.ok) return "";
    const parsed = parseBuildingLedgerHubResponse(await res.text());
    if (!parsed || (parsed.resultCode && parsed.resultCode !== "00") || parsed.totalCount > parsed.list.length) return "";
    const main = parsed.list.filter(row => text(row.mainAtchGbCdNm).includes("주건축물") || text(row.mainAtchGbCd) === "0");
    const candidates = main.length ? main : parsed.list;
    if (candidates.length !== 1) return "";
    return parkingCountFromTitle(candidates[0]);
  } catch { return ""; }
}
