import { cache } from "react";
import { supabase } from "@/lib/supabase";
import { normalizePropertyForDisplay } from "@/lib/property-normalize";
import { formatPropertyPriceDisplay } from "@/lib/property-price";
import { getVerifiedSaleInfo } from "@/lib/sale-property-verification";
import type { Property } from "@/types/property";

function isPublicProperty(property: Property | null | undefined) {
  return Boolean(property) && property?.is_hidden !== true;
}

function hasAdminLockedData(property: Property) {
  const description = String(property.description ?? "");
  return description.includes("<!--PROPERTY_ADMIN_META:") || description.includes("<!--PROPERTY_OPTIONS:");
}

function applyVerifiedSaleInfo(property: Property): Property {
  const normalized = normalizePropertyForDisplay(property);
  const priced = { ...normalized, price: formatPropertyPriceDisplay(normalized.price) };

  // 관리자가 매물정보/옵션/설명을 한 번 저장한 매물은 관리자 입력을 최우선으로 유지한다.
  // 과거 주소별 검증 기본값이 이후 관리자 수정값을 다시 덮어쓰지 않게 한다.
  if (hasAdminLockedData(property)) return priced;

  const verified = getVerifiedSaleInfo(priced);
  if (!verified) return priced;

  return {
    ...priced,
    area: verified.area || priced.area,
    floor: verified.floor || priced.floor,
    description: verified.description || priced.description,
  };
}

export const getProperty = cache(async function getProperty(id: number) {
  const { data, error } = await supabase
    .from("properties")
    .select("*, property_images(*)")
    .eq("id", id)
    .single();

  // 숨김 매물도 직접 상세 URL에서는 확인할 수 있게 유지한다.
  // is_hidden은 홈/검색/관련 매물 목록 노출만 제어한다.
  // 이렇게 하면 관리자 수정 후 기존 매물번호 상세 페이지가 404로 바뀌지 않는다.
  if (error || !data) {
    return null;
  }

  return applyVerifiedSaleInfo(data as Property);
});

export async function getLatestProperties(limit = 6) {
  const { data } = await supabase
    .from("properties")
    .select("*, property_images(*)")
    .order("created_at", { ascending: false })
    .limit(Math.max(limit * 2, limit));

  return ((data ?? []) as Property[])
    .filter(isPublicProperty)
    .map(applyVerifiedSaleInfo)
    .slice(0, limit);
}

export async function getRelatedProperties(id: number, type: string) {
  const { data } = await supabase
    .from("properties")
    .select("*")
    .neq("id", id)
    .eq("type", type)
    .order("created_at", { ascending: false })
    .limit(12);

  return ((data ?? []) as Property[])
    .filter(isPublicProperty)
    .map(applyVerifiedSaleInfo)
    .sort((a, b) => {
      const featuredDifference = Number(b.is_featured) - Number(a.is_featured);
      if (featuredDifference !== 0) return featuredDifference;
      return (a.display_order ?? 0) - (b.display_order ?? 0);
    })
    .slice(0, 3);
}


function normalizedBuildingAddress(value: string | null | undefined) {
  return String(value || "").trim().replace(/\s+/g, " ").replace(/\s*(?:제?\d+층)?\s*\d+호\s*$/u, "").trim();
}

export async function getSameAddressProperties(id: number, address?: string | null) {
  const base = normalizedBuildingAddress(address);
  if (!base) return [];
  // Keep the existing 100-row search window and address normalization.
  // Fetch full records and image metadata only for the six selected matches.
  const { data: candidates, error: candidateError } = await supabase
    .from("properties")
    .select("id,address,is_hidden,listing_status")
    .neq("id", id)
    .order("created_at", { ascending: false })
    .limit(100);
  if (candidateError || !candidates) return [];
  const ids = candidates
    .filter((p) => p.is_hidden !== true && p.listing_status !== "completed" && normalizedBuildingAddress(p.address) === base)
    .slice(0, 6)
    .map((p) => p.id);
  if (ids.length === 0) return [];
  const { data, error } = await supabase
    .from("properties")
    .select("*, property_images(*)")
    .in("id", ids);
  if (error || !data) return [];
  const byId = new Map((data as Property[]).map((p) => [p.id, p]));
  return ids.flatMap((id) => {
    const p = byId.get(id);
    return p && isPublicProperty(p) && p.listing_status !== "completed" && normalizedBuildingAddress(p.address) === base
      ? [applyVerifiedSaleInfo(p)]
      : [];
  });
}
