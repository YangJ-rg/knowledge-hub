import { CodeStaticParserService } from './code-static-parser.service';

describe('CodeStaticParserService', () => {
  const service = new CodeStaticParserService();

  it('从 Java 控制器中提取类、端点和方法，且保留源码定位', () => {
    const symbols = service.parse(
      'src/main/java/CouponController.java',
      `@RestController\nclass CouponController {\n  @Operation(summary = "使用优惠券")\n  @PostMapping("/coupons/use")\n  public Result useCoupon(String code) {\n    return service.use(code);\n  }\n}`,
    );

    expect(symbols.map((item) => item.name)).toEqual(
      expect.arrayContaining([
        'CouponController',
        'Post /coupons/use',
        'useCoupon',
      ]),
    );
    expect(symbols.find((item) => item.name === 'useCoupon')).toMatchObject({
      language: 'java',
      startLine: 3,
      relativePath: 'src/main/java/CouponController.java',
      content: expect.stringContaining('@Operation(summary = "使用优惠券")'),
    });
  });

  it('覆盖 Vue、React、TypeScript 和 JavaScript 的常见函数声明', () => {
    expect(
      service.parse(
        'src/App.vue',
        '<script setup>\nfunction submitOrder() {}\n</script>',
      ),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ language: 'vue', name: 'submitOrder' }),
      ]),
    );
    expect(
      service.parse(
        'src/Order.tsx',
        'export const Order = () => { return null; };',
      ),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ language: 'react', name: 'Order' }),
      ]),
    );
    expect(
      service.parse(
        'src/order.ts',
        'export function calculateTotal() { return 1; }',
      ),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          language: 'typescript',
          name: 'calculateTotal',
        }),
      ]),
    );
    expect(
      service.parse('src/server.js', 'async function startServer() {}'),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          language: 'javascript',
          name: 'startServer',
        }),
      ]),
    );
  });

  it('提取 Vue Options API 中的 computed 和 methods，保留展示条件源码', () => {
    const symbols = service.parse(
      'src/pages/buyOrderB/components/BottomBtn.vue',
      `<template><BottomVipBtn v-if="isShowVipEntry" /></template>
<script>
export default {
  computed: {
    isShowVipEntry() {
      if (!this.isVipEntryEnabled) return false;
      return !this.isVipUser;
    },
  },
  methods: {
    async handleClickVipEntry() {
      return true;
    },
  },
};
</script>`,
    );

    expect(symbols).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          language: 'vue',
          symbolKind: 'function',
          name: 'isShowVipEntry',
          startLine: 5,
          content: expect.stringContaining('isVipEntryEnabled'),
        }),
        expect.objectContaining({
          language: 'vue',
          name: 'handleClickVipEntry',
        }),
      ]),
    );
  });

  it('组件符号保留 template 事件，供点击链关系索引使用', () => {
    const symbols = service.parse(
      'src/components/OrderBtn.vue',
      `<template><button @click.stop="handleClick">联系客服</button></template>
<script>
export default {
  methods: {
    async handleClick() { return true; },
  },
};
</script>`,
    );

    expect(symbols.find((item) => item.symbolKind === 'component')).toEqual(
      expect.objectContaining({
        content: expect.stringContaining('@click.stop="handleClick"'),
      }),
    );
  });
});
