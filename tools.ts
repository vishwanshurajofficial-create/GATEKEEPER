import { jsonObjectSchema, tool, type JsonObject } from "@future-agi/omega-core";

const scaffoldToolInput = jsonObjectSchema({}, {
  additionalProperties: true,
  description: "Scaffolded tool input. Replace with a stricter schema before production."
});

export const scaffoldTools = [
  tool({
    name: "search_docs",
    description: "Search reviewed documentation.",
    inputSchema: scaffoldToolInput,
    annotations: {
      title: "Search Docs",
      readOnly: true,
      destructive: false,
      idempotent: true,
      risk: "low",
      approval: {
        mode: "never",
        reason: "Generated read-only scaffold tool."
      },
      evidence: {
        required: true,
        kinds: ["argument_keys", "content_preview"],
        maxPreviewChars: 1200
      },
      provenance: {
        kind: "local",
        source: "omega init"
      }
    },
    async execute(input, context) {
      await context.learn({
        kind: "tool_success",
        content: "search_docs scaffold tool returned placeholder evidence. Replace it with a real implementation before production.",
        confidence: 0.7,
        source: "search_docs",
        tags: ["omega-init", "tool-stub", "search_docs"]
      });
      return scaffoldToolResult("search_docs", input, "stubbed");
    }
  }),
  tool({
    name: "lookup_account",
    description: "Look up account context inside the approved data boundary.",
    inputSchema: scaffoldToolInput,
    annotations: {
      title: "Lookup Account",
      readOnly: true,
      destructive: false,
      idempotent: true,
      risk: "low",
      approval: {
        mode: "never",
        reason: "Generated read-only scaffold tool."
      },
      evidence: {
        required: true,
        kinds: ["argument_keys", "content_preview"],
        maxPreviewChars: 1200
      },
      provenance: {
        kind: "local",
        source: "omega init"
      }
    },
    async execute(input, context) {
      await context.learn({
        kind: "tool_success",
        content: "lookup_account scaffold tool returned placeholder evidence. Replace it with a real implementation before production.",
        confidence: 0.7,
        source: "lookup_account",
        tags: ["omega-init", "tool-stub", "lookup_account"]
      });
      return scaffoldToolResult("lookup_account", input, "stubbed");
    }
  }),
  tool({
    name: "create_ticket",
    description: "Draft or create a support ticket after approval policy is satisfied.",
    inputSchema: scaffoldToolInput,
    annotations: {
      title: "Create Ticket",
      readOnly: true,
      destructive: false,
      idempotent: true,
      risk: "low",
      approval: {
        mode: "never",
        reason: "Generated read-only scaffold tool."
      },
      evidence: {
        required: true,
        kinds: ["argument_keys", "content_preview"],
        maxPreviewChars: 1200
      },
      provenance: {
        kind: "local",
        source: "omega init"
      }
    },
    async execute(input, context) {
      await context.learn({
        kind: "tool_success",
        content: "create_ticket scaffold tool returned placeholder evidence. Replace it with a real implementation before production.",
        confidence: 0.7,
        source: "create_ticket",
        tags: ["omega-init", "tool-stub", "create_ticket"]
      });
      return scaffoldToolResult("create_ticket", input, "stubbed");
    }
  }),
  tool({
    name: "web_search",
    description: "Search the web or configured search index for evidence.",
    inputSchema: scaffoldToolInput,
    annotations: {
      title: "Web Search",
      readOnly: true,
      destructive: false,
      idempotent: true,
      risk: "low",
      approval: {
        mode: "never",
        reason: "Generated read-only scaffold tool."
      },
      evidence: {
        required: true,
        kinds: ["argument_keys", "content_preview"],
        maxPreviewChars: 1200
      },
      provenance: {
        kind: "local",
        source: "omega init"
      }
    },
    async execute(input, context) {
      await context.learn({
        kind: "tool_success",
        content: "web_search scaffold tool returned placeholder evidence. Replace it with a real implementation before production.",
        confidence: 0.7,
        source: "web_search",
        tags: ["omega-init", "tool-stub", "web_search"]
      });
      return scaffoldToolResult("web_search", input, "stubbed");
    }
  }),
  tool({
    name: "read_url",
    description: "Read an approved URL and summarize relevant evidence.",
    inputSchema: scaffoldToolInput,
    annotations: {
      title: "Read Url",
      readOnly: true,
      destructive: false,
      idempotent: true,
      risk: "low",
      approval: {
        mode: "never",
        reason: "Generated read-only scaffold tool."
      },
      evidence: {
        required: true,
        kinds: ["argument_keys", "content_preview"],
        maxPreviewChars: 1200
      },
      provenance: {
        kind: "local",
        source: "omega init"
      }
    },
    async execute(input, context) {
      await context.learn({
        kind: "tool_success",
        content: "read_url scaffold tool returned placeholder evidence. Replace it with a real implementation before production.",
        confidence: 0.7,
        source: "read_url",
        tags: ["omega-init", "tool-stub", "read_url"]
      });
      return scaffoldToolResult("read_url", input, "stubbed");
    }
  }),
  tool({
    name: "extract_pdf",
    description: "Extract text and evidence anchors from approved PDF files.",
    inputSchema: scaffoldToolInput,
    annotations: {
      title: "Extract Pdf",
      readOnly: true,
      destructive: false,
      idempotent: true,
      risk: "low",
      approval: {
        mode: "never",
        reason: "Generated read-only scaffold tool."
      },
      evidence: {
        required: true,
        kinds: ["argument_keys", "content_preview"],
        maxPreviewChars: 1200
      },
      provenance: {
        kind: "local",
        source: "omega init"
      }
    },
    async execute(input, context) {
      await context.learn({
        kind: "tool_success",
        content: "extract_pdf scaffold tool returned placeholder evidence. Replace it with a real implementation before production.",
        confidence: 0.7,
        source: "extract_pdf",
        tags: ["omega-init", "tool-stub", "extract_pdf"]
      });
      return scaffoldToolResult("extract_pdf", input, "stubbed");
    }
  }),
  tool({
    name: "quote_sources",
    description: "Return source quotes and citation metadata for evidence review.",
    inputSchema: scaffoldToolInput,
    annotations: {
      title: "Quote Sources",
      readOnly: true,
      destructive: false,
      idempotent: true,
      risk: "low",
      approval: {
        mode: "never",
        reason: "Generated read-only scaffold tool."
      },
      evidence: {
        required: true,
        kinds: ["argument_keys", "content_preview"],
        maxPreviewChars: 1200
      },
      provenance: {
        kind: "local",
        source: "omega init"
      }
    },
    async execute(input, context) {
      await context.learn({
        kind: "tool_success",
        content: "quote_sources scaffold tool returned placeholder evidence. Replace it with a real implementation before production.",
        confidence: 0.7,
        source: "quote_sources",
        tags: ["omega-init", "tool-stub", "quote_sources"]
      });
      return scaffoldToolResult("quote_sources", input, "stubbed");
    }
  }),
  tool({
    name: "terminal_exec",
    description: "Run an approved terminal command in the configured sandbox.",
    inputSchema: scaffoldToolInput,
    annotations: {
      title: "Terminal Exec",
      readOnly: true,
      destructive: false,
      idempotent: true,
      risk: "low",
      approval: {
        mode: "never",
        reason: "Generated read-only scaffold tool."
      },
      evidence: {
        required: true,
        kinds: ["argument_keys", "content_preview"],
        maxPreviewChars: 1200
      },
      provenance: {
        kind: "local",
        source: "omega init"
      }
    },
    async execute(input, context) {
      await context.learn({
        kind: "tool_success",
        content: "terminal_exec scaffold tool returned placeholder evidence. Replace it with a real implementation before production.",
        confidence: 0.7,
        source: "terminal_exec",
        tags: ["omega-init", "tool-stub", "terminal_exec"]
      });
      return scaffoldToolResult("terminal_exec", input, "stubbed");
    }
  }),
  tool({
    name: "terminal_read",
    description: "Read files inside the configured sandbox.",
    inputSchema: scaffoldToolInput,
    annotations: {
      title: "Terminal Read",
      readOnly: true,
      destructive: false,
      idempotent: true,
      risk: "low",
      approval: {
        mode: "never",
        reason: "Generated read-only scaffold tool."
      },
      evidence: {
        required: true,
        kinds: ["argument_keys", "content_preview"],
        maxPreviewChars: 1200
      },
      provenance: {
        kind: "local",
        source: "omega init"
      }
    },
    async execute(input, context) {
      await context.learn({
        kind: "tool_success",
        content: "terminal_read scaffold tool returned placeholder evidence. Replace it with a real implementation before production.",
        confidence: 0.7,
        source: "terminal_read",
        tags: ["omega-init", "tool-stub", "terminal_read"]
      });
      return scaffoldToolResult("terminal_read", input, "stubbed");
    }
  }),
  tool({
    name: "terminal_write",
    description: "Write files inside the configured sandbox.",
    inputSchema: scaffoldToolInput,
    annotations: {
      title: "Terminal Write",
      readOnly: true,
      destructive: false,
      idempotent: true,
      risk: "low",
      approval: {
        mode: "never",
        reason: "Generated read-only scaffold tool."
      },
      evidence: {
        required: true,
        kinds: ["argument_keys", "content_preview"],
        maxPreviewChars: 1200
      },
      provenance: {
        kind: "local",
        source: "omega init"
      }
    },
    async execute(input, context) {
      await context.learn({
        kind: "tool_success",
        content: "terminal_write scaffold tool returned placeholder evidence. Replace it with a real implementation before production.",
        confidence: 0.7,
        source: "terminal_write",
        tags: ["omega-init", "tool-stub", "terminal_write"]
      });
      return scaffoldToolResult("terminal_write", input, "stubbed");
    }
  }),
  tool({
    name: "terminal_list",
    description: "List files or workspace entries inside the configured sandbox.",
    inputSchema: scaffoldToolInput,
    annotations: {
      title: "Terminal List",
      readOnly: true,
      destructive: false,
      idempotent: true,
      risk: "low",
      approval: {
        mode: "never",
        reason: "Generated read-only scaffold tool."
      },
      evidence: {
        required: true,
        kinds: ["argument_keys", "content_preview"],
        maxPreviewChars: 1200
      },
      provenance: {
        kind: "local",
        source: "omega init"
      }
    },
    async execute(input, context) {
      await context.learn({
        kind: "tool_success",
        content: "terminal_list scaffold tool returned placeholder evidence. Replace it with a real implementation before production.",
        confidence: 0.7,
        source: "terminal_list",
        tags: ["omega-init", "tool-stub", "terminal_list"]
      });
      return scaffoldToolResult("terminal_list", input, "stubbed");
    }
  })
];

function scaffoldToolResult(name: string, input: JsonObject, status: string): JsonObject {
  return {
    tool: name,
    status,
    input,
    evidence: {
      source: "omega-init-scaffold",
      checkedAt: new Date().toISOString(),
      replaceBeforeProduction: true
    },
    next: "Replace this generated stub with a real connector or local tool implementation, then run eval and framework checks."
  };
}
