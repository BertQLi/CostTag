/**
 * 二级页面的统一页头：大标题 + 右上角备份入口。
 *
 * 备份按钮做成"图标 + 文字"的胶囊而不是纯图标：备份是这个产品唯一的
 * 数据出口，小图标用户找不到，也会低估它的重要性。
 */
import { Icon } from "./components.tsx";

export function PageHeader({
  title,
  onOpenData,
}: {
  title: string;
  onOpenData: () => void;
}) {
  return (
    <header className="page-header">
      <h1>{title}</h1>
      <button
        className="corner-button with-label"
        onClick={onOpenData}
        aria-label="数据与备份"
        title="数据与备份"
      >
        <Icon name="data" />
        <span>备份</span>
      </button>
    </header>
  );
}
