import { t } from '../i18n';

export const documentCategories = [
  { id: '20001', label: '产品文档', key: 'core.category.product' },
  { id: '20002', label: '技术文档', key: 'core.category.technical' },
  { id: '20003', label: '培训资料', key: 'core.category.training' },
  { id: '20004', label: '制度流程', key: 'core.category.policy' },
  { id: '20005', label: '市场营销', key: 'core.category.marketing' },
  { id: '20006', label: '简历人员', key: 'core.category.resume' },
  { id: '20007', label: '合同法务', key: 'core.category.legal' },
  { id: '20008', label: '财务报表', key: 'core.category.finance' },
  { id: '20099', label: '其他文档', key: 'core.category.other' },
];

// Localize built-in categories only when both the ID and the label match.
export function categoryDisplayName(category) {
  const label = category?.label;
  const id = String(category?.categoryId ?? category?.id ?? '');
  const builtIn = documentCategories.find((item) => item.id === id && item.label === label);
  if (builtIn) return t(builtIn.key);
  if (!id && label === '未分类') return t('core.home.uncategorized');
  return label;
}

const categoryTagTypes = ['primary', 'success', 'warning', 'info', 'danger'];

const fallbackPalette = {
  color: '#667085',
  background: '#f2f4f7',
  border: '#e4e7ec',
};

const categoryPalettes = {
  20001: { color: '#1677ff', background: '#edf5ff', border: '#c9dcff' },
  20002: { color: '#16a36a', background: '#ecfdf3', border: '#bbf7d0' },
  20003: { color: '#d97706', background: '#fff7ed', border: '#fed7aa' },
  20004: { color: '#7c3aed', background: '#f5f3ff', border: '#ddd6fe' },
  20005: { color: '#0891b2', background: '#ecfeff', border: '#a5f3fc' },
  20006: { color: '#0f766e', background: '#f0fdfa', border: '#99f6e4' },
  20007: { color: '#dc2626', background: '#fef2f2', border: '#fecaca' },
  20008: { color: '#4f46e5', background: '#eef2ff', border: '#c7d2fe' },
  20099: fallbackPalette,
};

export function getDocumentCategoryId(category) {
  if (!category) return '';
  const label = String(category.label ?? category.categoryName ?? '').trim();
  const labelId = documentCategories.find((item) => item.label === label)?.id;
  if (labelId) return labelId;
  if (category.id) return String(category.id);
  if (category.categoryId) return String(category.categoryId);
  return '';
}

export function getDocumentCategoryTagType(category) {
  const categoryId = getDocumentCategoryId(category);
  if (!categoryId) return 'info';
  const index = Number(categoryId.slice(-2)) || 0;
  return categoryTagTypes[index % categoryTagTypes.length];
}

export function getDocumentCategoryPalette(category) {
  const categoryId = getDocumentCategoryId(category);
  return categoryPalettes[categoryId] ?? fallbackPalette;
}

export function getDocumentCategoryTagStyle(category) {
  const palette = getDocumentCategoryPalette(category);
  return {
    color: palette.color,
    backgroundColor: palette.background,
    borderColor: palette.border,
    '--el-tag-text-color': palette.color,
    '--el-tag-bg-color': palette.background,
    '--el-tag-border-color': palette.border,
  };
}

export function getDocumentCategoryChartColor(category) {
  return getDocumentCategoryPalette(category).color;
}
