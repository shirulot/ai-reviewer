/**
 * 有效抽查优先级分类器（纯确定性规则，透明无黑盒）
 * 帮助审阅者在看大量 Diff 时明确区分：
 * - must_review（优先精读）：核心业务逻辑、数据模型、禁区/越界、有风险信号的文件
 * - sample（建议抽查）：测试代码、布局 XML、配置清单或小幅逻辑改动
 * - low_risk_asset（低风险资源）：drawable/shape/color/strings XML、文档、图标或零风险样式微调
 */
import type { FileDiffMeta, FileTriageTier } from '../domain/types';

const LOW_RISK_RESOURCE_PATH =
  /(^|\/)(res\/(drawable|color|values|mipmap|font|anim)|drawable|assets|icons|images|docs)\//i;
const LOW_RISK_FILE_PATTERN =
  /((^|\/)(app_bg_|bg_|ic_|shape_|selector_|colors|strings|dimens|styles)[^/]*\.xml$|\.(md|mdx|txt|svg|png|jpg|jpeg|webp|gif|ico)$)/i;
const LAYOUT_OR_TEST_PATTERN =
  /(^|\/)(res\/layout\/|tests?\/|__tests__\/)|(_layout_|_view_|_item_|_dialog_|activity_|fragment_)[^/]*\.xml$|\.(test|spec)\.[a-z0-9]+$|test\.(kt|java|swift|go)$/i;
const CORE_CODE_EXTENSION =
  /\.(kt|kts|java|swift|m|mm|ets|ts|tsx|js|jsx|go|py|rs|cs|php|rb|cpp|cc|c|sql|proto|graphql|gql|dart|glsl|metal)$/i;
const HIGH_IMPACT_FILENAME =
  /(model|dto|contract|schema|api|service|repository|repo|store|viewmodel|controller|route|handler|auth|payment|billing|player|manager|engine|bridge|migration)/i;

export function classifyFileReviewTriage(file: FileDiffMeta): {
  tier: FileTriageTier;
  reason: string;
} {
  if (file.isProtectedTouch) {
    return { tier: 'must_review', reason: '触碰核心禁区' };
  }
  if (file.isOutOfScope) {
    return { tier: 'must_review', reason: '超出允许范围' };
  }
  if (file.signalCount > 0) {
    return { tier: 'must_review', reason: `命中 ${file.signalCount} 条风险信号` };
  }

  const lower = file.path.toLowerCase();
  const changedLines = file.additions + file.deletions;

  if (LOW_RISK_RESOURCE_PATH.test(lower) || LOW_RISK_FILE_PATTERN.test(lower)) {
    return { tier: 'low_risk_asset', reason: '样式/资源/文档类低风险变更' };
  }

  if (LAYOUT_OR_TEST_PATTERN.test(lower)) {
    return { tier: 'sample', reason: '测试或界面布局文件，建议快速抽查' };
  }

  if (CORE_CODE_EXTENSION.test(lower)) {
    if (HIGH_IMPACT_FILENAME.test(lower) || changedLines >= 15) {
      return { tier: 'must_review', reason: '核心逻辑/数据契约或较大代码变更' };
    }
    return { tier: 'sample', reason: '小幅代码改动，建议抽查' };
  }

  if (/\.(css|scss|less|wxss|acss)$/i.test(lower) && changedLines <= 20) {
    return { tier: 'low_risk_asset', reason: '小幅样式调整' };
  }

  return { tier: 'sample', reason: '常规配置或辅助文件' };
}
