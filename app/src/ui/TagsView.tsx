import { useMemo, useState } from "react";
import type { TagView } from "../domain/tag-service.ts";
import { Icon } from "./components.tsx";
import { PageHeader } from "./PageHeader.tsx";
import { displayAmount } from "./format.ts";

/** 列表排序维度。默认「常用」：真实账本里 41/75 个标签只用过一次，按次数排才读得懂。 */
type TagSort = "usage" | "recent" | "name";

/**
 * 标签页 —— **我用过哪些词**。
 *
 * 产品裁决（2026-11-15）：tag 即简短的自然语言。
 * 所以这一页不再是"标签体系管理"，只是一个词表：
 *
 *   * 没有"新建标签" —— 记账时打什么词，什么词就存在；
 *   * 没有父子、没有同义、没有待归类、没有清理空标签；
 *   * 只有：搜索、排序、看每个词用了多少次花了多少钱、改名、隐藏。
 *
 * 标签"是否存在"不再是一个需要维护的状态，所以这一页也就没有了
 * "待办清单"和"空标签死路"这两类问题。
 */
export function TagsView({
  tags,
  onOpenTag,
  onOpenData,
}: {
  tags: TagView[];
  /** 点标签 → 进入详情页看具体消费。改名/隐藏在详情页里做。 */
  onOpenTag: (tag: TagView) => void;
  onOpenData: () => void;
}) {
  const [nameFilter, setNameFilter] = useState("");
  const [sort, setSort] = useState<TagSort>("usage");

  const visibleTags = useMemo(() => {
    const needle = nameFilter.trim().toLowerCase();
    const filtered = needle
      ? tags.filter((tag) => tag.name.toLowerCase().includes(needle))
      : tags.slice();
    return filtered.sort((a, b) => {
      if (sort === "usage") return b.usageCount - a.usageCount || a.name.localeCompare(b.name, "zh");
      if (sort === "name") return a.name.localeCompare(b.name, "zh");
      return (b.lastUsedAtMs ?? 0) - (a.lastUsedAtMs ?? 0);
    });
  }, [tags, nameFilter, sort]);

  return (
    <main className="view">
      <PageHeader title="标签" onOpenData={onOpenData} />

      <div className="tag-filters">
        <div className="search-box">
          <Icon name="search" />
          <input
            value={nameFilter}
            onChange={(event) => setNameFilter(event.target.value)}
            placeholder="搜索标签"
            aria-label="搜索标签"
          />
          <button onClick={() => setNameFilter("")} aria-label="清空搜索词">
            <Icon name="close" />
          </button>
        </div>
        <div className="tag-filter-row">
          <p className="tag-overview">
            {visibleTags.length} 个词
            {nameFilter.trim() ? `（共 ${tags.length} 个）` : ""}
          </p>
          <div className="segmented">
            <button className={sort === "usage" ? "active" : ""} onClick={() => setSort("usage")}>
              常用
            </button>
            <button className={sort === "recent" ? "active" : ""} onClick={() => setSort("recent")}>
              最近
            </button>
            <button className={sort === "name" ? "active" : ""} onClick={() => setSort("name")}>
              名称
            </button>
          </div>
        </div>
      </div>

      {!visibleTags.length && (
        <p className="tag-count">
          {nameFilter.trim()
            ? `没有匹配「${nameFilter.trim()}」的标签。`
            : "还没有标签。记账时在金额后面写几个词，它们就会出现在这里。"}
        </p>
      )}

      <div className="tag-list">
        {visibleTags.map((tag) => (
          <button key={tag.id} onClick={() => onOpenTag(tag)}>
            <span>
              <b>{tag.name}</b>
            </span>
            <span className="tag-row-stat">
              <strong>¥{displayAmount(tag.amountMinor)}</strong>
              <small>{tag.usageCount} 笔</small>
            </span>
            <span className="row-arrow">›</span>
          </button>
        ))}
      </div>

    </main>
  );
}
