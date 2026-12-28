import { notFound } from "next/navigation";

/**
 * Any path under a locale that no route matches. Without this segment Next answers with its
 * default (English, unstyled) 404; throwing notFound() here renders app/[lang]/not-found.tsx inside
 * the localized root layout instead. Reads no params or user data.
 */
export default function UnknownRoute(): never {
  notFound();
}
