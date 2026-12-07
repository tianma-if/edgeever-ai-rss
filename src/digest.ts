import type { FeedCategory } from "./catalog";
import { articleFreshness, clusterRelatedArticles } from "./dedupe";
import type { Article } from "./feed";

export const DAILY_DIGEST_TAG = "AI-RSS-Daily";
export const DAILY_DIGEST_WINDOW_MS = 24 * 60 * 60 * 1_000;
export const MAX_DIGEST_ARTICLES = 20;

export const digestDateKey = (date: Date): string => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
};

export const digestTitle = (dateKey: string, categoryName: string): string =>
  `${dateKey} · ${categoryName} · RSS 日报`;

export const digestTags = (dateKey: string, categoryId: string): string[] => [
  "RSS",
  "AI-RSS",
  DAILY_DIGEST_TAG,
  `AI-RSS-Category-${categoryId}`,
  `AI-RSS-Date-${dateKey}`,
];

const balanceDigestArticles = (articles: Article[], limit: number): Article[] => {
  if (articles.length <= 1) return articles.slice(0, limit);
  const sourceCount = new Set(articles.map((article) => article.sourceId)).size;
  const maxPerSource = Math.max(3, Math.ceil(limit / Math.max(1, sourceCount)));
  const selected: Article[] = [];
  const selectedIds = new Set<string>();
  const perSource = new Map<string, number>();

  const add = (article: Article): boolean => {
    if (selectedIds.has(article.id) || (perSource.get(article.sourceId) ?? 0) >= maxPerSource) return false;
    selected.push(article);
    selectedIds.add(article.id);
    perSource.set(article.sourceId, (perSource.get(article.sourceId) ?? 0) + 1);
    return true;
  };

  const freshestByRole = new Map<string, Article>();
  for (const article of articles) {
    const role = article.sourceRole ?? "general";
    if (!freshestByRole.has(role)) freshestByRole.set(role, article);
  }
  for (const article of freshestByRole.values()) {
    if (selected.length >= limit) break;
    add(article);
  }
  for (const article of articles) {
    if (selected.length >= limit) break;
    add(article);
  }

  return selected.sort((left, right) => articleFreshness(right).localeCompare(articleFreshness(left)));
};

export const recentCategoryArticles = (
  articles: Article[],
  categoryId: string,
  now: Date,
  limit = MAX_DIGEST_ARTICLES,
  windowHours = DAILY_DIGEST_WINDOW_MS / (60 * 60 * 1_000),
): Article[] => {
  const cutoff = now.getTime() - windowHours * 60 * 60 * 1_000;
  const recent = articles
    .filter((article) => {
      if (article.categoryId !== categoryId || !article.publishedAt) return false;
      const timestamp = new Date(article.publishedAt).getTime();
      return Number.isFinite(timestamp) && timestamp >= cutoff && timestamp <= now.getTime();
    })
    .sort((left, right) => (right.publishedAt ?? "").localeCompare(left.publishedAt ?? ""));
  return balanceDigestArticles(clusterRelatedArticles(recent), limit);
};

export const formatDigestTime = (date: Date): string => {
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  return `${hours}:${minutes}`;
};

const markdownEscape = (value: string): string => value.replace(/([\\`*_{}\[\]()#+.!|>])/g, "\\$1");

const markdownUrl = (value: string): string => value.replace(/</g, "%3C").replace(/>/g, "%3E");

// Keep link labels from ending in a file extension (for example arXiv cs.AI),
// which EdgeEver otherwise displays as a downloadable attachment.
const sourceLink = (name: string, url: string): string =>
  `[${markdownEscape(`${name} · 原文`)}](<${markdownUrl(url)}>)`;

const sourceLinks = (article: Article): string => [
  sourceLink(article.sourceName, article.url),
  ...(article.relatedCoverage ?? []).map((coverage) =>
    sourceLink(`佐证 · ${coverage.sourceName}`, coverage.url),
  ),
].join(" · ");

const unwrapOuterMarkdownFence = (value: string): string => {
  const trimmed = value.trim();
  const match = trimmed.match(/^```(?:markdown|md)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/i);
  return match ? match[1]!.trim() : trimmed;
};

export const renderDigestBody = (markdown: string, articles: Article[]): string => {
  const stripped = unwrapOuterMarkdownFence(markdown)
    .replace(/^>\s*💡\s*\*\*?今日速览\*?\*?.*?(?:\n\s*---\s*(?:\n|$)|(?=\n\s*##\s*\d+))/s, "")
    .trimStart();
  const normalized = stripped
    .replace(/(〔\d+〕)\s*(?=〔\d+〕)/g, "$1 · ")
    .replace(/([。！？；])\s*(?=〔\d+〕)/g, "$1 ");
  return normalized.replace(/〔(\d+)〕/g, (citation, rawIndex: string) => {
    const article = articles[Number(rawIndex) - 1];
    return article ? sourceLinks(article) : citation;
  });
};

export const digestArticlePayload = (articles: Article[]) => articles.map((article, index) => ({
  index: index + 1,
  title: article.title.slice(0, 300),
  source: article.sourceName.slice(0, 100),
  publishedAt: article.publishedAt,
  summary: article.summary.slice(0, 500),
  excerpt: (article.content || article.summary).slice(0, 1_600),
  relatedCoverage: article.relatedCoverage?.slice(0, 3).map((coverage) => ({
    source: coverage.sourceName.slice(0, 100),
    title: coverage.title.slice(0, 180),
    publishedAt: coverage.publishedAt,
  })),
}));

export const buildDigestMarkdown = (input: {
  title: string;
  category: FeedCategory;
  generatedAt: Date;
  articles: Article[];
  aiMarkdown: string;
  windowHours?: number;
}): string => {
  const dateKey = digestDateKey(input.generatedAt);
  const time = formatDigestTime(input.generatedAt);
  const meta = `> 📅 **${dateKey}** ｜ 🏷️ **${markdownEscape(input.category.name)}** ｜ ⏱️ **${input.articles.length} 篇精选**（最近 ${input.windowHours ?? 24} 小时）· ${time} 生成`;
  return [
    meta,
    renderDigestBody(input.aiMarkdown.trim(), input.articles),
  ].join("\n\n");
};
