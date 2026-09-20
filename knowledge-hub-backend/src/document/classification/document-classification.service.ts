import { Injectable } from '@nestjs/common';
import {
  DOCUMENT_CATEGORIES,
  DocumentCategoryDefinition,
} from './document-classification.constants';

interface ClassificationRule {
  categoryId: string;
  keywords: string[];
  extensionBoost?: string[];
}

export interface DocumentClassificationResult extends DocumentCategoryDefinition {
  confidence: number;
  matchedKeywords: string[];
  source: 'auto-rule';
}

@Injectable()
export class DocumentClassificationService {
  private readonly categoryMap = new Map(
    DOCUMENT_CATEGORIES.map((item) => [item.id, item]),
  );

  private readonly rules: ClassificationRule[] = [
    {
      categoryId: '20001',
      keywords: [
        '需求',
        'prd',
        '产品',
        '原型',
        '交互',
        '功能点',
        '用户故事',
        '验收标准',
        '改版',
        '大类页',
      ],
    },
    {
      categoryId: '20002',
      keywords: [
        '技术',
        '架构',
        '接口',
        'api',
        'sdk',
        '数据库',
        '部署',
        '代码',
        '前端',
        '后端',
        'vue',
        'vite',
        'webpack',
        'rag',
        'agent',
      ],
    },
    {
      categoryId: '20003',
      keywords: [
        '培训',
        '课件',
        '教材',
        '学习',
        '教程',
        '手册',
        '指南',
        '入职',
        '讲义',
      ],
      extensionBoost: ['ppt', 'pptx'],
    },
    {
      categoryId: '20004',
      keywords: [
        '制度',
        '流程',
        '规范',
        '审批',
        '报销',
        '权限',
        '管理办法',
        '申请',
        '标准',
      ],
    },
    {
      categoryId: '20005',
      keywords: [
        '市场',
        '营销',
        '运营',
        '销售',
        '活动',
        '投放',
        '增长',
        '广告',
        '推广',
        '转化',
      ],
    },
    {
      categoryId: '20006',
      keywords: [
        '简历',
        '求职',
        '候选人',
        '工作经历',
        '教育背景',
        '职位名称',
        '期望职位',
        '专业技能',
        '自我评价',
        '员工',
        '人事',
        '招聘',
      ],
    },
    {
      categoryId: '20007',
      keywords: [
        '合同',
        '协议',
        '法务',
        '条款',
        '甲方',
        '乙方',
        '签署',
        '采购合同',
        '招标',
        '投标',
      ],
    },
    {
      categoryId: '20008',
      keywords: [
        '财务',
        '预算',
        '费用',
        '报表',
        '结算',
        '发票',
        '金额',
        '收入',
        '支出',
        '利润',
      ],
      extensionBoost: ['xls', 'xlsx', 'csv'],
    },
  ];

  classify(input: {
    title: string;
    filename: string;
    extension: string;
    content: string;
  }): DocumentClassificationResult {
    const haystack = [
      input.title,
      input.filename,
      input.extension,
      input.content.slice(0, 10000),
    ]
      .join('\n')
      .toLowerCase();

    const scored = this.rules.map((rule) => {
      const matchedKeywords = rule.keywords.filter((keyword) =>
        haystack.includes(keyword.toLowerCase()),
      );
      const extensionHit =
        rule.extensionBoost?.includes(input.extension) ?? false;
      const score = matchedKeywords.length * 10 + (extensionHit ? 8 : 0);
      return { rule, matchedKeywords, score };
    });

    scored.sort((a, b) => b.score - a.score);
    const best = scored[0];
    const category =
      best?.score > 0
        ? this.categoryMap.get(best.rule.categoryId)
        : this.categoryMap.get('20099');
    const maxScore = Math.max(best?.score ?? 0, 20);

    return {
      ...(category ?? DOCUMENT_CATEGORIES[DOCUMENT_CATEGORIES.length - 1]),
      confidence: best?.score
        ? Math.min(Number((best.score / maxScore).toFixed(2)), 0.98)
        : 0.2,
      matchedKeywords: best?.matchedKeywords ?? [],
      source: 'auto-rule',
    };
  }

  listCategories() {
    return DOCUMENT_CATEGORIES;
  }
}
