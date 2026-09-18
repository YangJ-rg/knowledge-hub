export interface DocumentCategoryDefinition {
  id: string;
  label: string;
  description: string;
}

export const DOCUMENT_CATEGORIES: DocumentCategoryDefinition[] = [
  {
    id: '20001',
    label: '产品文档',
    description: '需求、PRD、产品方案、原型说明',
  },
  {
    id: '20002',
    label: '技术文档',
    description: '架构、接口、研发、部署、代码相关文档',
  },
  {
    id: '20003',
    label: '培训资料',
    description: '培训课件、学习材料、操作手册',
  },
  {
    id: '20004',
    label: '制度流程',
    description: '制度、流程、规范、审批、报销等文档',
  },
  {
    id: '20005',
    label: '市场营销',
    description: '市场、运营、销售、活动、投放相关文档',
  },
  {
    id: '20006',
    label: '简历人员',
    description: '简历、候选人、员工信息、人事相关文档',
  },
  {
    id: '20007',
    label: '合同法务',
    description: '合同、协议、法务、条款、招投标文档',
  },
  {
    id: '20008',
    label: '财务报表',
    description: '预算、财务、报表、费用、结算、Excel 数据',
  },
  {
    id: '20099',
    label: '其他文档',
    description: '暂未识别出明确业务分类的文档',
  },
];

export const DOCUMENT_CATEGORY_LABEL_BY_ID = new Map(
  DOCUMENT_CATEGORIES.map((item) => [item.id, item.label]),
);
