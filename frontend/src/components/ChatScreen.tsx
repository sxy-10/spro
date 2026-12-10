import React, { useEffect, useRef, useState } from 'react';
import type { ChatMessageItem, DetailedItinerary } from '../types';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { ConsultChatScreen } from './ConsultChatScreen';
import { ChatComposer } from './ChatComposer';
import { Icon } from './Icon';

interface ChatScreenProps {
  messages: ChatMessageItem[];
  onSendMessage: (userText: string,attachments:string[],attachmentNames:string[]) => Promise<boolean>;
  onStop:()=>void;
  chatError:string;
  onResetChat?: () => void;
  onOpenItineraryClick: (plan: DetailedItinerary) => void;
  onExperienceJudgeClick: () => void;
  isLoading?: boolean;
  user?: any;
  onOpenLogin?: () => void;
  initialMode?: 'ai' | 'consult';
  /** 当前 AI 方案的摘要（标题/天数/预算），切到人工时一键发给顾问 */
  planSummary?: string;
}

export const ChatScreen: React.FC<ChatScreenProps> = ({
  messages,
  onSendMessage,onStop,chatError,
  onResetChat,
  onOpenItineraryClick,
  onExperienceJudgeClick,
  isLoading = false,
  user,
  onOpenLogin,
  initialMode = 'ai',
  planSummary
}) => {
  const [inputText, setInputText] = useState('');

  const scrollAreaRef = useRef<HTMLDivElement>(null);
  const lastMessageRef = useRef<HTMLDivElement>(null);
  const [mode, setMode] = useState<'ai' | 'consult'>(initialMode);

  useEffect(() => {
    const area = scrollAreaRef.current;
    const lastMessage = lastMessageRef.current;
    if (!area) return;
    if (lastMessage && !isLoading && lastMessage.offsetHeight > area.clientHeight) {
      area.scrollTop += lastMessage.getBoundingClientRect().top - area.getBoundingClientRect().top - 8;
    } else {
      area.scrollTop = area.scrollHeight;
    }
  }, [messages, isLoading, mode]);

  const handleQuickPrompt = (promptText: string) => {
    setInputText(promptText);
  };

  return (
    <div className="screen-chat-container">
      {/* 顶部智能体与人工咨询双模切换胶囊 */}
      <div className="agent-mode-switcher-bar">
        <button
          type="button"
          className={`agent-mode-btn ${mode === 'ai' ? 'active' : ''}`}
          onClick={() => setMode('ai')}
        >
          <Icon name="sparkles" size={16} className="mode-btn-icon" />
          <span>旅行助手</span>
        </button>
        <button
          type="button"
          className={`agent-mode-btn ${mode === 'consult' ? 'active' : ''}`}
          onClick={() => setMode('consult')}
        >
          <Icon name="headset" size={16} className="mode-btn-icon" />
          <span>人工顾问</span>
        </button>
      </div>

      {mode === 'consult' ? (
        <ConsultChatScreen
          user={user}
          onOpenLogin={onOpenLogin}
          onBackToAi={() => setMode('ai')}
          planSummary={planSummary}
        />
      ) : (
        <>
          <div className="chat-top-navbar" aria-label="对话操作">
            <button type="button" className="chat-toolbar-button" disabled={isLoading} onClick={onResetChat}>
              <Icon name="plus" size={16} /> 新对话
            </button>
          </div>

          {/* 聊天内容可滚动流 */}
          <div className="chat-scroll-area" ref={scrollAreaRef}>
            {/* 欢迎与新手引导卡片 */}
            {messages.length === 0 && <div className="chat-welcome-box">
              <h2 className="welcome-main-heading">想去哪里？</h2>
              <p className="welcome-description">我可以帮你发掘附近灵感、活动、路线</p>

              {/* 行程判官体验胶囊条 */}
              <div className="judge-experience-banner">
                <div className="banner-left-info">
                  看看旅行助手怎样检查一份示例行程
                </div>
                <button
                  type="button"
                  className="btn-experience-pill"
                  onClick={onExperienceJudgeClick}
                >
                  试用行程检查
                </button>
              </div>

              {/* 快捷推荐提示卡 */}
              <div className="quick-suggestions-list">
                <button
                  type="button"
                  className="quick-suggestion-item"
                  onClick={() => handleQuickPrompt('帮我创建出行计划：成都出发去云南5天4晚，2人，预算8000，休闲不累')}
                >
                  <span>帮我创建出行计划</span>
                  <Icon name="arrow-right" size={14} className="corner-arrow-icon" />
                </button>
                <button
                  type="button"
                  className="quick-suggestion-item"
                  onClick={() => handleQuickPrompt('帮我解析行程/地点：昆明翠湖-大理洱海-丽江雪山路线合理度')}
                >
                  <span>帮我看看这些地点怎么安排</span>
                  <Icon name="arrow-right" size={14} className="corner-arrow-icon" />
                </button>
                <button
                  type="button"
                  className="quick-suggestion-item highlight-consult"
                  onClick={() => setMode('consult')}
                >
                  <span><Icon name="headset" size={15} /> 咨询人工顾问</span>
                  <Icon name="arrow-right" size={14} className="corner-arrow-icon" />
                </button>
              </div>
            </div>}

            {/* 消息对话渲染 */}
            <div className="chat-messages-thread">
              {messages.map((item, index) => (
                <div
                  key={item.id}
                  ref={index === messages.length - 1 ? lastMessageRef : undefined}
                  className={`chat-bubble-row ${item.sender === 'user' ? 'bubble-row-user' : 'bubble-row-agent'}`}
                >
                  {item.sender === 'user' ? (
                    <div className="bubble-user-content">
                      {item.content}
                      {item.attachmentNames?.length ? <ul className="chat-sent-attachments" aria-label="附件">
                        {item.attachmentNames.map((name,index)=><li key={index}>{name}</li>)}
                      </ul> : null}
                      {item.createdAt && <div className="chat-bubble-timestamp">{item.createdAt}</div>}
                    </div>
                  ) : (
                    <div className="bubble-agent-card">
                      <div className="agent-text-body">
                        <Markdown
                          remarkPlugins={[remarkGfm]}
                          skipHtml
                          disallowedElements={['img', 'input']}
                          components={{
                            table: ({ children }) => <div className="agent-table-wrap"><table>{children}</table></div>
                          }}
                        >
                          {item.content}
                        </Markdown>
                      </div>

                      {item.createdAt && <div className="chat-bubble-timestamp" style={{ color: '#8d9f93' }}>{item.createdAt}</div>}

                      {/* 行程附言链接 */}
                      {item.itinerary && (
                        <button type="button" className="agent-itinerary-footer-link" onClick={() => {
                          if (item.itinerary) onOpenItineraryClick(item.itinerary);
                        }}>
                          查看并保存行程 <Icon name="arrow-right" size={14} />
                        </button>
                      )}
                    </div>
                  )}
                </div>
              ))}

              {isLoading && (
                <div className="chat-bubble-row bubble-row-agent">
                  <div className="bubble-agent-card loading-card">
                    <span className="spinner-dot"></span>
                    <span>正在准备回复…</span>
                  </div>
                </div>
              )}
            </div>
          </div>

          {chatError && <p role="status">{chatError}</p>}
          <ChatComposer value={inputText} setValue={setInputText} loading={isLoading} loggedIn={Boolean(user)} onOpenLogin={onOpenLogin} onStop={onStop} onSend={onSendMessage} />
        </>
      )}
    </div>
  );
};
