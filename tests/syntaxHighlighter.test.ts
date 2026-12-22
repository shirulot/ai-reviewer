import { describe, expect, it } from 'vitest';
import type { DiffLine } from '@core/domain/types';
import {
  detectCodeLanguage,
  highlightDiffHunkLines,
  highlightLinesByLanguage,
} from '../apps/desktop/renderer/src/features/workbench/syntaxHighlighter';

describe('多语言识别与无 XSS 语法高亮引擎', () => {
  it('覆盖全栈、移动端（Android/iOS/鸿蒙/小程序）、Shader 与运维配置类型识别', () => {
    expect(detectCodeLanguage('src/pages/CheckoutPage.tsx')).toEqual({
      id: 'typescript',
      label: 'TSX',
    });
    expect(detectCodeLanguage('entry/src/main/ets/pages/Index.ets')).toEqual({
      id: 'typescript',
      label: 'ArkTS',
    });
    expect(detectCodeLanguage('pages/order/detail.wxml')).toEqual({
      id: 'xml',
      label: 'WXML',
    });
    expect(detectCodeLanguage('pages/order/detail.wxss')).toEqual({
      id: 'css',
      label: 'WXSS',
    });
    expect(detectCodeLanguage('app/src/main/java/OrderViewModel.kt')).toEqual({
      id: 'kotlin',
      label: 'Kotlin',
    });
    expect(detectCodeLanguage('app/build.gradle.kts')).toEqual({
      id: 'kotlin',
      label: 'Gradle KTS',
    });
    expect(detectCodeLanguage('app/build.gradle')).toEqual({
      id: 'groovy',
      label: 'Gradle (Groovy)',
    });
    expect(detectCodeLanguage('ios/App/CheckoutView.swift')).toEqual({
      id: 'swift',
      label: 'Swift',
    });
    expect(detectCodeLanguage('ios/Podfile')).toEqual({
      id: 'ruby',
      label: 'Podfile (Ruby)',
    });
    expect(detectCodeLanguage('shaders/beauty.frag')).toEqual({
      id: 'glsl',
      label: 'GLSL (Fragment)',
    });
    expect(detectCodeLanguage('shaders/filter.metal')).toEqual({
      id: 'cpp',
      label: 'Metal',
    });
    expect(detectCodeLanguage('proto/order.proto')).toEqual({
      id: 'protobuf',
      label: 'Protobuf',
    });
    expect(detectCodeLanguage('deploy/Dockerfile.prod')).toEqual({
      id: 'dockerfile',
      label: 'Dockerfile',
    });
    expect(detectCodeLanguage('backend/migrations/001.sql')).toEqual({
      id: 'sql',
      label: 'SQL',
    });
    expect(detectCodeLanguage('config/.env.production')).toEqual({
      id: 'ini',
      label: 'Env',
    });

    // .h 头文件按内容区分 Objective-C 与 C/C++
    expect(
      detectCodeLanguage('ios/Bridge.h', ['#import <Foundation/Foundation.h>', '@interface Bridge : NSObject']),
    ).toEqual({
      id: 'objectivec',
      label: 'Objective-C',
    });
    expect(detectCodeLanguage('native/math.h', ['#pragma once', 'int add(int a, int b);'])).toEqual({
      id: 'cpp',
      label: 'C/C++ Header',
    });

    // 无扩展名脚本通过 Shebang 识别，未知纯文本安全回退
    expect(detectCodeLanguage('scripts/sync', ['#!/usr/bin/env python3', 'print(1)'])).toEqual({
      id: 'python',
      label: 'Python',
    });
    expect(detectCodeLanguage('notes/README.unknownext', ['plain text'])).toEqual({
      id: null,
      label: 'Plain Text',
    });
  });

  it('Diff Hunk 旧侧与新侧分别词法分析，跨行注释准确且被删除的未闭合注释不污染新增行', () => {
    const hunkLines: DiffLine[] = [
      { type: 'context', oldLineNumber: 1, newLineNumber: 1, content: '/* 多行注释开始' },
      { type: 'context', oldLineNumber: 2, newLineNumber: 2, content: ' * 注释第二行' },
      { type: 'context', oldLineNumber: 3, newLineNumber: 3, content: ' */' },
      { type: 'del', oldLineNumber: 4, newLineNumber: null, content: '/* 删除了未闭合注释' },
      { type: 'add', oldLineNumber: null, newLineNumber: 4, content: 'export const total = 42;' },
    ];

    const res = highlightDiffHunkLines('typescript', hunkLines);

    // 第 2 行位于多行注释内，必须保持 hljs-comment
    const line2New = res.newSideByLineIndex.get(1) ?? [];
    expect(line2New.some((seg) => seg.className?.includes('hljs-comment'))).toBe(true);

    // 第 5 行（新增行）不应被第 4 行（删除行）未闭合的 /* 污染，应正常识别 export/const 关键字与数字 42
    const addedLine = res.newSideByLineIndex.get(4) ?? [];
    expect(addedLine.some((seg) => seg.text === 'export' && seg.className?.includes('hljs-keyword'))).toBe(true);
    expect(addedLine.some((seg) => seg.text === '42' && seg.className?.includes('hljs-number'))).toBe(true);
    expect(addedLine.map((s) => s.text).join('')).toBe('export const total = 42;');
  });

  it('支持 Kotlin / Swift / SQL / WXML 实际语法着色，且超长压缩行与恶意标签安全降级无 XSS', () => {
    const kt = highlightLinesByLanguage('kotlin', ['data class Order(val id: String, val amount: Int = 10)']);
    expect(kt[0].some((s) => s.text.includes('data') && s.className?.includes('hljs-keyword'))).toBe(true);
    expect(kt[0].some((s) => s.text === '10' && s.className?.includes('hljs-number'))).toBe(true);

    const swift = highlightLinesByLanguage('swift', ['func pay(amount: Double) -> Bool { return true }']);
    expect(swift[0].some((s) => s.text === 'func' && s.className?.includes('hljs-keyword'))).toBe(true);

    const wxml = highlightLinesByLanguage('xml', ['<view class="card"><text>{{title}}</text></view>']);
    expect(wxml[0].some((s) => s.text === 'view' && s.className?.includes('hljs-name'))).toBe(true);

    // 超长压缩行自动跳过分词但保持原文本完整不丢失
    const hugeLine = `const x = "${'a'.repeat(2000)}";`;
    const resHuge = highlightLinesByLanguage('javascript', [hugeLine, 'return x;']);
    expect(resHuge).toHaveLength(2);
    expect(resHuge[0].map((s) => s.text).join('')).toBe(hugeLine);
    expect(resHuge[1].some((s) => s.text === 'return' && s.className?.includes('hljs-keyword'))).toBe(true);

    // 原始文本内尖括号保留为纯字符串，不生成 HTML 标记字符串
    const xssLine = '<script>alert("xss")</script>';
    const resXss = highlightLinesByLanguage('xml', [xssLine]);
    expect(resXss[0].map((s) => s.text).join('')).toBe(xssLine);
  });
});
