import { StreamableHTTPTransport } from "@hono/mcp";
import { Hono } from "hono";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

/** HTMLから検索結果を抽出 */
function extractSearchResults(html: string) {
  const results: Array<{
    title: string;
    url: string;
    description: string;
  }> = [];

  // <div id="web">内の<ol><li>を抽出
  const webMatch = html.match(/<div id="web">[\s\S]*?<ol>([\s\S]*?)<\/ol>/);
  if (!webMatch) return results;

  const listItems = webMatch[1].match(/<li>[\s\S]*?<\/li>/g) || [];
  
  for (const item of listItems) {
    // タイトルとURL
    const linkMatch = item.match(/<a href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/);
    if (!linkMatch) continue;
    
    const url = linkMatch[1];
    const titleHtml = linkMatch[2];
    const title = titleHtml.replace(/<[^>]*>/g, '').trim();
    
    // 説明文
    const descMatch = item.match(/<div>([^<]*(?:<b>[^<]*<\/b>[^<]*)*)<\/div>/);
    const description = descMatch 
      ? descMatch[1].replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').trim()
      : '';
    
    results.push({ title, url, description });
  }

  return results;
}

/** ページネーション情報を抽出 */
function extractPagination(html: string, currentPage: number) {
  const paginationMatch = html.match(/<div id="pg">([\s\S]*?)<\/div>/);
  if (!paginationMatch) {
    return {
      currentPage,
      hasNext: false,
      hasPrev: false,
      totalPages: 1,
    };
  }

  const pgContent = paginationMatch[1];
  
  // ページ番号のリンクを抽出
  const pageLinks = pgContent.match(/&amp;b=(\d+)/g) || [];
  const pageNumbers = pageLinks.map(link => {
    const bValue = parseInt(link.match(/\d+/)?.[0] || '1');
    return Math.floor((bValue - 1) / 10) + 1;
  });
  
  const totalPages = Math.max(currentPage, ...pageNumbers, 10);
  const hasNext = pgContent.includes('次へ');
  const hasPrev = currentPage > 1;

  return {
    currentPage,
    hasNext,
    hasPrev,
    totalPages,
  };
}

/** 総検索結果数を抽出 */
function extractTotalResults(html: string) {
  const match = html.match(/約([0-9,]+)件/);
  if (!match) return null;
  return match[1].replace(/,/g, '');
}

/** 検索結果をMarkdown形式に変換 */
function formatAsMarkdown(structuredContent: {
  query: string;
  page: number;
  totalResults: string | null;
  results: Array<{ title: string; url: string; description: string }>;
  pagination: {
    currentPage: number;
    hasNext: boolean;
    hasPrev: boolean;
    totalPages: number;
  };
}): string {
  let markdown = '';
  
  markdown += `# 検索結果\n`;
  markdown += `**ページ:** ${structuredContent.page} / ${structuredContent.pagination.totalPages}\n`;
  markdown += `**総検索結果数:** 約${structuredContent.totalResults || '不明'}件\n\n`;
  
  markdown += '## 一覧\n';
  
  structuredContent.results.forEach((result, index) => {
    markdown += `### ${index + 1}. ${result.title}\n`;
    markdown += `**URL:** [${result.url}](${result.url})\n`;
    markdown += `**説明:** ${result.description}\n\n`;
  });
  
  markdown += '## ページ情報\n';
  markdown += `- **現在のページ:** ${structuredContent.pagination.currentPage}\n`;
  markdown += `- **前ページ:** ${structuredContent.pagination.hasPrev ? structuredContent.pagination.currentPage - 1 : 'なし'}\n`;
  markdown += `- **次ページ:** ${structuredContent.pagination.hasNext ? structuredContent.pagination.currentPage + 1 : 'なし'}\n`;
  markdown += `- **総ページ数:** ${structuredContent.pagination.totalPages}\n`;
  
  return markdown;
}

/** MCPサーバーを作成する関数 */
export function createMcpServer() {
  const mcpServer = new McpServer({
    name: "yahoo-mcp",
    version: "1.0.0",
  });

  // MCPサーバーから呼び出すことができるツールの定義
  mcpServer.registerTool("Search", {
    // ツール名
    title: "Search",
    // ツールの説明
    description: "Perform a web search and return the results by yahoo japan. Query should be word-based with spaces between words.",
    // ツールの情報
    annotations: {
      readOnlyHint: true,
      openWorldHint: true,
    },
    // ツールの引数
    inputSchema: {
      query: z.string().describe("Search query string"),
      page: z.number().optional().describe("Page number (1-based). Default is 1."),
    },
    // ツールの出力形式
    outputSchema: {
      result: z.string().describe("The search results"),
    },
  }, async ({ query, page = 1 }) => {
    // ページネーション: b=1, 11, 21, 31... (10件ごと)
    const startIndex = (page - 1) * 10 + 1;
    const bParam = startIndex > 1 ? `&b=${startIndex}` : '';
    const url = `https://search.yahoo.co.jp/search?p=${encodeURIComponent(query)}&ei=UTF-8${bParam}`;
    
    const html = await fetch(url).then((res) => res.text());

    // HTMLから検索結果を抽出
    const results = extractSearchResults(html);
    const pagination = extractPagination(html, page);
    
    const structuredContent = {
      query,
      page,
      totalResults: extractTotalResults(html),
      results,
      pagination,
    };

    // Markdown形式で返却する
    const markdownContent = formatAsMarkdown(structuredContent);
    return {
      content: [{
        type: "text",
        text: markdownContent,
      }],
      structuredContent: {
        result: markdownContent,
      },
    };
  });

  return mcpServer;
}

const app = new Hono();

app.all("/mcp", async (c) => {
  // mcpサーバーを作成
  const mcpServer = createMcpServer();
  // 通信に利用するTransportを作成
  const transport = new StreamableHTTPTransport();
  // mcpサーバーに接続
  await mcpServer.connect(transport);
  // mcpサーバーへリクエストを送り、結果を返却
  return transport.handleRequest(c);
});

export default app satisfies Deno.ServeDefaultExport;
