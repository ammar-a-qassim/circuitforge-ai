// Shell strings in English and Arabic. Engineering terms (ERC, SPICE, part names, units)
// stay in English in both languages, as they appear on datasheets and parts.

export type Lang = "en" | "ar";

const en = {
  file: "File", edit: "Edit", newBlank: "New blank circuit", newTemplate: "New from template…", openFile: "Open file…",
  download: "Download .cfschematic", undo: "Undo", redo: "Redo", rotate: "Rotate", del: "Delete",
  select: "Select", wire: "Wire", jumper: "Jumper",
  export: "Export", exportSvg: "Schematic image (SVG)", exportPng: "Schematic image (PNG)", exportBom: "Parts list (CSV)",
  exportFile: "Project file (.cfschematic)",
  theme: "Theme", light: "Light", dark: "Dark", system: "System",
  stageDraft: "Draft", stageCheck: "Check", stageSimulate: "Simulate", stageBuild: "Build",
  schematic: "Schematic", breadboard: "Breadboard",
  searchParts: "Search parts", partsCount: "parts", simOnly: "Simulates", all: "All",
  simulates: "simulated in SPICE", diagramOnly: "diagram only: modelled as a load",
  noMatch: "No part matches", schematicOnly: "Symbols",
  ground: "Ground", netLabel: "Net label",
  toPlace: "To place", allPlaced: "All parts placed",
  wireColour: "Wire colour (visual only; never changes connectivity)",
  startTitle: "What do you want to build?",
  startLede: "Start from a tested circuit or a blank sheet. Everything autosaves in this browser.",
  blank: "Blank canvas", blankHint: "Empty schematic",
  openHint: "A .cfschematic.json file",
  templates: "Templates", close: "Close",
  unsaved: "unsaved", notInProject: "Not in a project",
  bomTitle: "Parts list", bomQty: "Qty", bomPart: "Part", bomValue: "Value", bomRefs: "References", bomSim: "Sim",
  bomEmpty: "Add parts to the schematic to get a parts list.",
  assemble: "Assemble on a breadboard", placed: "placed", openBreadboard: "Open breadboard view",
  bbMatches: "The breadboard matches the schematic. Ready to build.",
  step: "Step",
};
export type Strings = typeof en;

const ar: Strings = {
  file: "ملف", edit: "تحرير", newBlank: "دائرة فارغة جديدة", newTemplate: "جديد من قالب…", openFile: "فتح ملف…",
  download: "تنزيل ‎.cfschematic", undo: "تراجع", redo: "إعادة", rotate: "تدوير", del: "حذف",
  select: "تحديد", wire: "سلك", jumper: "سلك توصيل",
  export: "تصدير", exportSvg: "صورة المخطط (SVG)", exportPng: "صورة المخطط (PNG)", exportBom: "قائمة القطع (CSV)",
  exportFile: "ملف المشروع (‎.cfschematic)",
  theme: "المظهر", light: "فاتح", dark: "داكن", system: "حسب النظام",
  stageDraft: "تصميم", stageCheck: "فحص", stageSimulate: "محاكاة", stageBuild: "بناء",
  schematic: "المخطط", breadboard: "لوحة التجارب",
  searchParts: "ابحث عن قطعة", partsCount: "قطعة", simOnly: "قابلة للمحاكاة", all: "الكل",
  simulates: "تُحاكى في SPICE", diagramOnly: "للرسم فقط: تُمثَّل كحِمل",
  noMatch: "لا توجد قطعة مطابقة", schematicOnly: "رموز",
  ground: "أرضي", netLabel: "اسم شبكة",
  toPlace: "بانتظار التركيب", allPlaced: "كل القطع مركّبة",
  wireColour: "لون السلك (للعرض فقط، لا يغيّر التوصيل)",
  startTitle: "ماذا تريد أن تبني؟",
  startLede: "ابدأ من دائرة مُختبرة أو من صفحة فارغة. كل شيء يُحفظ تلقائياً في هذا المتصفح.",
  blank: "لوحة فارغة", blankHint: "مخطط فارغ",
  openHint: "ملف ‎.cfschematic.json",
  templates: "قوالب", close: "إغلاق",
  unsaved: "غير محفوظ", notInProject: "ليس ضمن مشروع",
  bomTitle: "قائمة القطع", bomQty: "العدد", bomPart: "القطعة", bomValue: "القيمة", bomRefs: "المراجع", bomSim: "محاكاة",
  bomEmpty: "أضف قطعاً إلى المخطط لتظهر قائمة القطع.",
  assemble: "التركيب على لوحة التجارب", placed: "مركّبة", openBreadboard: "افتح عرض لوحة التجارب",
  bbMatches: "لوحة التجارب مطابقة للمخطط. جاهزة للبناء.",
  step: "خطوة",
};

export const STRINGS: Record<Lang, Strings> = { en, ar };

/** Part-catalog category titles in Arabic (English comes from schemas/parts.v1.json). */
export const CATEGORY_AR: Record<string, string> = {
  passive: "عناصر خاملة", sources: "مصادر", input: "مداخل", output: "مخارج",
  semiconductors: "أشباه موصلات", ics: "دوائر متكاملة", mcu: "متحكمات دقيقة", modules: "وحدات جاهزة",
};
