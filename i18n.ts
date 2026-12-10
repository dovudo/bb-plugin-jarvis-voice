// Two interface languages. English is the default; the plugin setting "Language" switches to Russian.
export const languages = ["en", "ru"] as const;
export type Lang = (typeof languages)[number];
export const isLang = (value: unknown): value is Lang => languages.includes(value as Lang);

// A table per language with the same keys; "{name}" placeholders are filled from vars.
export function translator<K extends string>(tables: Record<Lang, Record<K, string>>) {
  return (lang: Lang, key: K, vars: Record<string, string | number> = {}) =>
    tables[lang][key].replace(/\{(\w+)\}/g, (_, name: string) => String(vars[name] ?? ""));
}

// Everything the server part says to the user. Texts for the dispatcher thread itself are English only (brain.ts).
export const serverText = translator({
  en: {
    thread: "BB thread",
    micOk: "I hear you.",
    option: "Option {number}. {label}",
    question: "Question {number}.",
    sayNumberOrAnswer: "Say the number or your own answer.",
    sayAnswer: "Say your answer.",
    sayNumbers: "Say the numbers of all options that fit.",
    sayNumber: "Say the option number.",
    waitingAnswer: "The agent in the thread “{title}” is waiting for an answer.",
    waitingAction: "The agent in the thread “{title}” is waiting for you. Open the thread.",
    threadInterrupted: "The thread “{title}” was interrupted.",
    threadFailed: "The thread “{title}” stopped with an error.",
    threadDone: "Done: “{title}”.",
    watchEnded: "I stopped following the thread “{title}”: it was closed.",
    queuedRemoved: "The message for the thread “{title}” was removed from the queue.",
    questionClosed: "This question is already closed or needs an action in BB.",
    noSuchNumber: "No option has that number. Say a number from the list.",
    optionsOnly: "The agent accepts only options from the list. Say the number.",
    clarifyAnswer: "Please clarify your answer.",
    answerSent: "The answer was sent to the agent.",
    previousQuestionClosed: "The previous question is closed.",
    queued: "Got it. I will finish the previous request and take this one next.",
    stillWorking: "Still working on it. I will tell you when there is a result.",
    done: "Done.",
    brainFailed: "The main Jarvis thread failed. Repeat the command and I will start a new one.",
    brainUnavailable: "Jarvis cannot start its thread right now. Check that Claude Code works on the BB server and try again.",
    busy: "The previous command is still being processed.",
    notRecognized: "I could not make out the speech. Please say it again.",
    transcriptionDown: "Speech recognition is temporarily unavailable.",
    speakFooter: "Begin your answer with a paragraph titled “In short”: 2–3 plain sentences without IDs, hashes, paths or links. " +
      "A voice assistant will read it aloud. Then give the details.",
  },
  ru: {
    thread: "Тред BB",
    micOk: "Слышу тебя.",
    option: "Вариант номер {number}. {label}",
    question: "Вопрос номер {number}.",
    sayNumberOrAnswer: "Назови номер или скажи свой ответ.",
    sayAnswer: "Скажи свой ответ.",
    sayNumbers: "Назови номера подходящих вариантов.",
    sayNumber: "Назови номер варианта.",
    waitingAnswer: "В треде «{title}» агент ждёт ответа.",
    waitingAction: "В треде «{title}» агент ждёт твоего действия. Открой тред.",
    threadInterrupted: "Тред «{title}» прерван.",
    threadFailed: "Тред «{title}» остановился с ошибкой.",
    threadDone: "Готово: «{title}».",
    watchEnded: "Наблюдение за тредом «{title}» завершилось. Тред закрыт.",
    queuedRemoved: "Сообщение в тред «{title}» было удалено из очереди.",
    questionClosed: "Этот вопрос уже закрыт или требует действия в BB.",
    noSuchNumber: "Такого номера нет. Назови номер из списка.",
    optionsOnly: "Агент принимает варианты из списка. Назови номер.",
    clarifyAnswer: "Уточни ответ.",
    answerSent: "Ответ отправлен агенту.",
    previousQuestionClosed: "Предыдущий вопрос закрыт.",
    queued: "Принял. Закончу с предыдущим и возьмусь за это.",
    stillWorking: "Ещё работаю над этим. Скажу, когда будет результат.",
    done: "Готово.",
    brainFailed: "В основном треде Jarvis случился сбой. Повтори команду, я начну новый.",
    brainUnavailable: "Jarvis сейчас не может запустить свой тред. Проверь, что Claude Code работает на сервере BB, и повтори.",
    busy: "Предыдущая команда ещё обрабатывается.",
    notRecognized: "Речь распозналась не по-русски. Повтори, пожалуйста.",
    transcriptionDown: "Распознавание речи временно недоступно.",
    speakFooter: "В самом начале ответа дай абзац «Коротко»: 2–3 предложения простыми словами, без ID, хешей, путей и ссылок. " +
      "Его зачитает вслух голосовой ассистент. Затем подробности.",
  },
});
