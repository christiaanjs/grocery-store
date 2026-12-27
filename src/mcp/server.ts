import type { Env, McpRequest, McpResponse, ToolResult } from "../types.ts";
import { getOrCreateHousehold } from "../db/queries.ts";
import type { Defer } from "../supermarkets/price-cache.ts";
import { ACTIVITY_TOOLS, handleActivityTool } from "./tools/activity.ts";
import { FEEDBACK_TOOLS, handleFeedbackTool } from "./tools/feedback.ts";
import { GROCERY_TOOLS, handleGroceryTool } from "./tools/grocery.ts";
import { MEAL_TOOLS, handleMealTool } from "./tools/meals.ts";
import { SUPERMARKET_TOOLS, handleSupermarketTool } from "./tools/supermarket.ts";
import { NUTRITION_TOOLS, handleNutritionTool } from "./tools/nutrition.ts";
import { PANTRY_TOOLS, handlePantryTool } from "./tools/pantry.ts";
import { PREFERENCE_TOOLS, handlePreferenceTool } from "./tools/preferences.ts";
import { PLAN_TOOLS, handlePlanTool } from "./tools/plan.ts";
import { INGREDIENT_TOOLS, handleIngredientTool } from "./tools/ingredients.ts";

const ALL_TOOLS = [...PANTRY_TOOLS, ...MEAL_TOOLS, ...PREFERENCE_TOOLS, ...FEEDBACK_TOOLS, ...GROCERY_TOOLS, ...NUTRITION_TOOLS, ...SUPERMARKET_TOOLS, ...PLAN_TOOLS, ...INGREDIENT_TOOLS, ...ACTIVITY_TOOLS];
const PROTOCOL_VERSION = "2024-11-05";

export async function handleMcp(request: Request, env: Env, userId: string, defer: Defer): Promise<Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json(
      { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } },
      { status: 400 },
    );
  }

  const req = body as McpRequest;

  // Notifications have no id — acknowledge without a body
  if (req.id === undefined) {
    return new Response(null, { status: 202 });
  }

  try {
    const result = await dispatch(req, env, userId, defer);
    return Response.json(result);
  } catch (error) {
    console.error("Unexpected error handling MCP request", {
      request: req,
      error,
    });
    return Response.json({
      jsonrpc: "2.0",
      id: req.id ?? null,
      error: { code: -32603, message: "Internal error" },
    });
  }
}

async function dispatch(req: McpRequest, env: Env, userId: string, defer: Defer): Promise<McpResponse> {
  const id = req.id ?? null;

  switch (req.method) {
    case "initialize": {
      const params = req.params as { protocolVersion?: string } | undefined;
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: params?.protocolVersion ?? PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: { name: "grocery-store", version: "0.0.1" },
        },
      };
    }

    case "tools/list":
      return { jsonrpc: "2.0", id, result: { tools: ALL_TOOLS } };

    case "tools/call": {
      const params = req.params as { name?: unknown; arguments?: unknown } | undefined;
      if (typeof params?.name !== "string") {
        return { jsonrpc: "2.0", id, error: { code: -32602, message: "Invalid params: name is required" } };
      }

      const args =
        typeof params.arguments === "object" && params.arguments !== null
          ? (params.arguments as Record<string, unknown>)
          : {};

      const householdId = await getOrCreateHousehold(env.DB, userId);

      const isPantryTool = PANTRY_TOOLS.some((t) => t.name === params.name);
      const isMealTool = MEAL_TOOLS.some((t) => t.name === params.name);
      const isPreferenceTool = PREFERENCE_TOOLS.some((t) => t.name === params.name);
      const isFeedbackTool = FEEDBACK_TOOLS.some((t) => t.name === params.name);
      const isGroceryTool = GROCERY_TOOLS.some((t) => t.name === params.name);
      const isNutritionTool = NUTRITION_TOOLS.some((t) => t.name === params.name);

      const isSupermarketTool = SUPERMARKET_TOOLS.some((t) => t.name === params.name);

      const isPlanTool = PLAN_TOOLS.some((t) => t.name === params.name);

      const isIngredientTool = INGREDIENT_TOOLS.some((t) => t.name === params.name);

      const isActivityTool = ACTIVITY_TOOLS.some((t) => t.name === params.name);

      if (!isActivityTool && !isIngredientTool && !isPlanTool && !isPantryTool && !isMealTool && !isPreferenceTool && !isFeedbackTool && !isGroceryTool && !isNutritionTool && !isSupermarketTool) {
        return { jsonrpc: "2.0", id, error: { code: -32601, message: `Unknown tool: ${params.name}` } };
      }

      let toolResult: ToolResult;
      if (isActivityTool) {
        toolResult = await handleActivityTool(params.name, args, env, householdId, userId);
      } else if (isIngredientTool) {
        toolResult = await handleIngredientTool(params.name, args, env.DB, householdId, { defer, batch: env.PRICE_BATCH_LOOKUP !== "false" });
      } else if (isPlanTool) {
        toolResult = await handlePlanTool(params.name, args, env.DB, householdId, { defer, batch: env.PRICE_BATCH_LOOKUP !== "false" });
      } else if (isPantryTool) {
        toolResult = await handlePantryTool(params.name, args, env.DB, householdId);
      } else if (isMealTool) {
        toolResult = await handleMealTool(params.name, args, env, householdId);
      } else if (isPreferenceTool) {
        toolResult = await handlePreferenceTool(params.name, args, env.DB, householdId);
      } else if (isFeedbackTool) {
        toolResult = await handleFeedbackTool(params.name, args, env, householdId);
      } else if (isGroceryTool) {
        toolResult = await handleGroceryTool(params.name, args, env.DB, householdId);
      } else if (isSupermarketTool) {
        toolResult = await handleSupermarketTool(params.name, args, env.DB, householdId, { defer, batch: env.PRICE_BATCH_LOOKUP !== "false" });
      } else {
        toolResult = await handleNutritionTool(params.name, args, env.DB, householdId);
      }

      return { jsonrpc: "2.0", id, result: toolResult };
    }

    default:
      return { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${req.method}` } };
  }
}
