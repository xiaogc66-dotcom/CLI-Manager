// 跨功能共享的消息内容判定入口：避免各视图把思考过程或工具调用误判为助手回答。
export {
  historyMessageNonReasoningContent,
  historyMessageReasoningContent,
  historyMessageTextContent,
  isAssistantAnswerMessage,
  isReasoningOnlyHistoryMessage,
} from "../lib/historyConversation";
