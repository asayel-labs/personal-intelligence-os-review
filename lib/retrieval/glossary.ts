// Bilingual concept glossary for lexical search (pure, no AI). A personal knowledge base mixes
// Arabic and English terms for the same idea ("ذكاء الأعمال" / "Business Intelligence" / "BI"), and
// the "simple" text-search configuration cannot know that. When a question names one of these
// concepts, the concept becomes one search unit — its phrases in both languages — instead of its
// separate everyday words (which match far too much: "الأعمال" alone matches business needs,
// business analysis, ...). Generic vocabulary only; nothing here is about the owner.

export type Concept = { ar: string[]; en: string[] };

export const CONCEPTS: Concept[] = [
  { ar: ["ذكاء الأعمال", "ذكاء اعمال"], en: ["business intelligence", "bi", "power bi"] },
  { ar: ["الذكاء الاصطناعي", "ذكاء اصطناعي"], en: ["artificial intelligence", "ai"] },
  { ar: ["الذكاء الاصطناعي التوليدي", "الذكاء التوليدي"], en: ["generative ai", "genai"] },
  { ar: ["تعلم الآلة", "التعلم الآلي"], en: ["machine learning", "ml"] },
  { ar: ["التعلم العميق"], en: ["deep learning"] },
  { ar: ["معالجة اللغة الطبيعية", "معالجة اللغات الطبيعية"], en: ["natural language processing", "nlp"] },
  { ar: ["نماذج اللغة الكبيرة", "النماذج اللغوية الكبيرة"], en: ["large language models", "large language model", "llm", "llms"] },
  { ar: ["هندسة الأوامر", "هندسة التلقين"], en: ["prompt engineering"] },
  { ar: ["وكلاء الذكاء الاصطناعي", "الوكلاء الأذكياء"], en: ["ai agents", "agents", "agentic"] },
  { ar: ["الرؤية الحاسوبية"], en: ["computer vision"] },
  { ar: ["علم البيانات", "علوم البيانات"], en: ["data science"] },
  { ar: ["تحليل البيانات", "تحليلات البيانات"], en: ["data analysis", "data analytics", "analytics"] },
  { ar: ["هندسة البيانات"], en: ["data engineering", "etl"] },
  { ar: ["قواعد البيانات", "قاعدة البيانات"], en: ["database", "databases", "sql"] },
  { ar: ["لوحات المعلومات", "لوحة المعلومات", "لوحات التحكم"], en: ["dashboard", "dashboards"] },
  { ar: ["تحليل الأعمال", "محلل أعمال", "محللة أعمال"], en: ["business analysis", "business analyst"] },
  { ar: ["الأتمتة", "أتمتة"], en: ["automation", "automate", "rpa"] },
  { ar: ["التحول الرقمي"], en: ["digital transformation"] },
  { ar: ["الحوسبة السحابية", "السحابة"], en: ["cloud computing", "cloud"] },
  { ar: ["إدارة المشاريع", "ادارة المشاريع"], en: ["project management"] },
  { ar: ["إدارة المنتجات", "إدارة المنتج"], en: ["product management"] },
  { ar: ["تجربة المستخدم"], en: ["user experience", "ux"] },
  { ar: ["واجهة المستخدم", "واجهات المستخدم"], en: ["user interface", "ui"] },
  { ar: ["الأمن السيبراني", "أمن المعلومات"], en: ["cybersecurity", "information security", "security"] },
  { ar: ["هندسة البرمجيات"], en: ["software engineering"] },
  { ar: ["تطوير الويب", "تطوير المواقع"], en: ["web development"] },
  { ar: ["علوم الحاسب", "علوم الحاسوب", "علم الحاسوب"], en: ["computer science"] },
  { ar: ["هندسة الحلول", "مهندس حلول", "مهندسة حلول"], en: ["solutions engineering", "solutions engineer", "solution architect"] },
  { ar: ["خدمة العملاء"], en: ["customer service", "customer support"] },
];

/** Search normalisation, the same rules as private.ar_search_norm (diacritics, tatweel, alef/ya/ta marbuta, "ال" prefixes). */
export function searchNorm(text: string): string {
  return text
    .normalize("NFC")
    .toLowerCase()
    .replace(/[ً-ٰٟـ]/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/(^|[^ء-ي])(وال|بال|كال|فال|لل|ال)([ء-ي]{2,})/g, "$1$3")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

const words = (s: string) => searchNorm(s).split(" ").filter(Boolean);

/** Concepts named in the question, longest phrase first, with the normalised words each one consumed. */
export function conceptsIn(question: string): { concept: Concept; consumed: string[] }[] {
  const q = words(question);
  const used = new Array(q.length).fill(false);
  const found: { concept: Concept; consumed: string[] }[] = [];
  const phrases = CONCEPTS.flatMap((concept) => [...concept.ar, ...concept.en].map((p) => ({ concept, w: words(p) })))
    .filter((p) => p.w.length)
    .sort((a, b) => b.w.length - a.w.length);
  for (const { concept, w } of phrases) {
    for (let i = 0; i + w.length <= q.length; i++) {
      if (used.slice(i, i + w.length).some(Boolean)) continue;
      if (w.every((x, k) => q[i + k] === x)) {
        for (let k = 0; k < w.length; k++) used[i + k] = true;
        if (!found.some((f) => f.concept === concept)) found.push({ concept, consumed: w });
        else found.find((f) => f.concept === concept)!.consumed.push(...w);
      }
    }
  }
  return found;
}

/** websearch_to_tsquery alternatives for a concept: each phrase quoted when it has several words. */
export function conceptTerms(concept: Concept): string[] {
  return [...new Set([...concept.ar, ...concept.en].map((p) => words(p).join(" ")))].map((p) => (p.includes(" ") ? `"${p}"` : p));
}
