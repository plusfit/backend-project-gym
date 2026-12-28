/**
 * Opt-in check of the configured AI provider, with invented data and no database.
 * It makes real API calls. Run with: npx tsx --env-file=.env scripts/ai-smoke.ts
 */

import "reflect-metadata";

import { Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";

import { AiService } from "../src/context/ai/ai.service";
import type { AiMessageRecord, AiOperation } from "../src/context/ai/entities/ai.entity";
import type { AiToolCall } from "../src/context/ai/providers/ai-provider";
import { createAiProvider } from "../src/context/ai/providers/ai-provider.factory";
import type { ProposalDraft } from "../src/context/ai/services/ai-tools.service";

const CLIENT_ID = "000000000000000000000001";
const MONDAY_ID = "000000000000000000000008";
const AVAILABLE_DAYS = 37;

let messages: AiMessageRecord[] = [];

/** Only what one chat turn needs. */
const repository = {
	getEpoch: async () => 0,
	reserveDailyMessage: async () => 1,
	releaseDailyMessage: async () => undefined,
	listMessages: async () => [],
	findActions: async () => [],
	createAction: async (clientId: string, operations: AiOperation[], expiresAt: Date) => ({
		id: "000000000000000000000002",
		clientId,
		status: "pending",
		operations,
		expiresAt,
	}),
	saveMessages: async (records: Omit<AiMessageRecord, "id">[]) => {
		messages = records.map((record, index) => ({ ...record, id: String(index) }));
		return messages;
	},
};

const slot = { scheduleId: MONDAY_ID, day: "Lunes", startTime: "8", endTime: "9" };
const tools = {
	run: async (_clientId: string, { name }: AiToolCall) => {
		const reply = (output: unknown) => JSON.stringify(output);
		switch (name) {
			case "get_my_plan_status":
				return reply({ plan: { name: "Plan Demo", daysPerWeek: 3 }, availableDays: AVAILABLE_DAYS });
			case "get_schedules_and_availability":
				return reply({ schedules: [{ ...slot, availableSpots: 4, enrolled: false }], mySchedules: [] });
			case "recommend_schedules":
				return reply({ usualStartHour: 8, recommendations: [{ ...slot, availableSpots: 4 }] });
			default:
				return reply({ routine: null });
		}
	},
	propose: async (_clientId: string, calls: AiToolCall[], draft: ProposalDraft) => {
		const operations: AiOperation[] = calls.flatMap(call => JSON.parse(call.arguments).operations ?? []);
		const isValid = operations.length === 1 && operations[0].scheduleId === MONDAY_ID;
		draft.operations = isValid ? [{ ...operations[0], summary: "Alta: Lunes de 08:00 a 09:00" }] : [];
		return JSON.stringify(isValid ? { ok: true } : { ok: false, error: "Uno de los horarios no existe." });
	},
};

async function main(): Promise<boolean> {
	// Keeps the safe failure reasons logged by AiService.
	Logger.overrideLogger(["error", "warn"]);
	const configService = new ConfigService();
	const provider = createAiProvider(configService);
	if (!provider.isConfigured()) {
		console.log("FAIL configuration: check AI_PROVIDER and the key of that provider");
		return false;
	}
	console.log(`Provider: ${provider.name}, model: ${provider.model}`);

	const service = new AiService(repository as never, provider, tools as never, {} as never, configService);
	const check = async (
		name: string,
		question: string,
		isExpected: (answer: AiMessageRecord, toolsCalled: string[]) => boolean,
	) => {
		messages = [];
		const startedAt = Date.now();
		let passed = false;
		try {
			await service.chat(CLIENT_ID, question);
			const answer = messages.at(-1);
			passed = answer !== undefined && isExpected(answer, answer.metrics?.toolsCalled ?? []);
		} catch {
			// AiService already logged the reason.
		}
		const toolsCalled = messages.at(-1)?.metrics?.toolsCalled.join(", ") || "none";
		console.log(`${passed ? "PASS" : "FAIL"} ${name} (${Date.now() - startedAt} ms, tools: ${toolsCalled})`);
		return passed;
	};

	const results = [
		await check(
			"plain question",
			"¿Para qué sirve entrar en calor antes de entrenar? Respondé en una frase.",
			({ content, metrics }) => content.length > 20 && (metrics?.completionTokens ?? 0) > 0,
		),
		await check(
			"tool call with follow-up answer",
			"¿Cuántos días disponibles me quedan?",
			({ content }, called) =>
				called.includes("get_my_plan_status") && content.includes(String(AVAILABLE_DAYS)),
		),
		await check(
			"schedule change proposal",
			"Anotame el lunes a las 8, por favor.",
			({ proposal }) =>
				proposal?.operations[0]?.type === "enroll" && proposal.operations[0].scheduleId === MONDAY_ID,
		),
	];
	return results.every(Boolean);
}

main()
	.then(passed => {
		process.exitCode = passed ? 0 : 1;
	})
	.catch((error: unknown) => {
		console.log(`FAIL unexpected ${error instanceof Error ? error.name : "error"}`);
		process.exitCode = 1;
	});
