import { executeAskCustomer } from './step-handlers/ask-customer';
import { executeCustomerTag } from './step-handlers/customer-tag';
import { executeFollowUp } from './step-handlers/follow-up';
import { executeAskHuman } from './step-handlers/ask-human';
import type { FlowAction, Step } from '@/types';
import type { JobContext, StepResult } from './types';
import { runToolImplementationSteps as runToolStepsImpl } from './step-tool-implementation';
import { executeCallApi, executeCallBot, MaybeSentError } from './step-handlers/network';
import {
  executeSendMessage,
  executeHardcode,
  executeRandomReply,
  executeTemplateMessage,
  executeForwardMessage,
} from './step-handlers/messaging';
import { executeLog, executeGetUserInfo, executeGetGroupInfo } from './step-handlers/log-users';
import { executeSetVariable, executeConditional, executeDelay } from './step-handlers/control';
import { executeHandleRequest, executeModerateMember, executeRecallMessage } from './step-handlers/request-recall';
import { executeExtractData } from './step-handlers/extract';
import {
  executeParseJson,
  executeStringifyJson,
  executeBase64Encode,
  executeBase64Decode,
  executeUrlEncode,
  executeUrlDecode,
} from './step-handlers/codec';
import { executeLlmAgent } from './step-handlers/llm-agent';
import { FlowRateError, takeStepRequest } from './flow-rate';

/**
 * Step 执行器（分发到 step-handlers/*）
 */
export class StepExecutor {
  static async execute(step: Step, context: JobContext): Promise<StepResult> {
    const startTime = Date.now();
    const action = step as FlowAction;

    console.debug('[Step] Start', {
      jobId: context.job.id,
      stepId: step.id,
      stepName: step.name,
      stepType: step.type,
      // 只记录键名：配置和变量里可能有 API Key、请求头等机密
      configKeys: Object.keys(step.config ?? {}),
      variableKeys: Object.keys(context.variables),
      stepResults: context.stepResults.length,
    });

    try {
      await takeStepRequest(step, context);
      let data: unknown;

      switch (step.type) {
        case 'call_api':
          data = await executeCallApi(action, context);
          break;
        case 'call_bot':
          data = await executeCallBot(action, context);
          break;
        case 'send_message':
          data = await executeSendMessage(action, context);
          break;
        case 'ask_human':
          data = await executeAskHuman(action, context);
          break;
        case 'moderate_member':
          data = await executeModerateMember(action, context);
          break;
        case 'customer_tag':
          data = await executeCustomerTag(action, context);
          break;
        case 'follow_up':
          data = await executeFollowUp(action, context);
          break;
        case 'ask_customer':
          data = await executeAskCustomer(action, context);
          break;
        case 'hardcode':
          data = await executeHardcode(action, context);
          break;
        case 'log':
          data = await executeLog(action, context);
          break;
        case 'get_user_info':
          data = await executeGetUserInfo(action, context);
          break;
        case 'get_group_info':
          data = await executeGetGroupInfo(action, context);
          break;
        case 'set_variable':
          data = await executeSetVariable(action, context);
          break;
        case 'conditional':
          data = await executeConditional(action, context);
          break;
        case 'delay':
          data = await executeDelay(action, context);
          break;
        case 'random_reply':
          data = await executeRandomReply(action, context);
          break;
        case 'template_message':
          data = await executeTemplateMessage(action, context);
          break;
        case 'forward_message':
          data = await executeForwardMessage(action, context);
          break;
        case 'handle_request':
          data = await executeHandleRequest(action, context);
          break;
        case 'recall_message':
          data = await executeRecallMessage(action, context);
          break;
        case 'extract_data':
          data = await executeExtractData(action, context);
          break;
        case 'llm_agent':
          data = await executeLlmAgent(action, context, (steps, parent, args) =>
            runToolStepsImpl((s, c) => StepExecutor.execute(s, c), steps, parent, args)
          );
          break;
        case 'parse_json':
          data = executeParseJson(action, context);
          break;
        case 'stringify_json':
          data = executeStringifyJson(action, context);
          break;
        case 'base64_encode':
          data = executeBase64Encode(action, context);
          break;
        case 'base64_decode':
          data = executeBase64Decode(action, context);
          break;
        case 'url_encode':
          data = executeUrlEncode(action, context);
          break;
        case 'url_decode':
          data = executeUrlDecode(action, context);
          break;
        default:
          throw new Error(`Unknown step type: ${step.type}`);
      }

      return {
        stepId: step.id,
        success: true,
        data,
        duration: Date.now() - startTime,
      };
    } catch (error) {
      return {
        stepId: step.id,
        success: false,
        error: error instanceof Error ? error.message : String(error),
        ...(error instanceof MaybeSentError ? { data: { type: 'call_api', maybeSent: true } } : {}),
        ...(error instanceof FlowRateError ? { rateLimited: error.scope } : {}),
        duration: Date.now() - startTime,
      };
    }
  }

  static async runToolImplementationSteps(
    steps: Step[],
    parentContext: JobContext,
    toolArgs: Record<string, unknown>
  ): Promise<{ ok: boolean; payload: string }> {
    return runToolStepsImpl((s, c) => StepExecutor.execute(s, c), steps, parentContext, toolArgs);
  }
}
