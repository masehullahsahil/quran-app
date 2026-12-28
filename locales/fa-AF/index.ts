/**
 * Dari — complete pack.
 *
 * Locale `fa-AF`: the Afghan variety of Persian. See shared/languages.ts for
 * why the region-tagged Persian code is used rather than `fa` or `prs`.
 *
 * Everything a learner reads is in Dari: the interface, the teacher's
 * instructions, the study controls, all 28 articulation notes, and the whole
 * Qaida course prose — every lesson and every exercise prompt. Nothing falls
 * back to English, and a coverage test fails the day something does.
 *
 * The register is Afghanistan Dari rather than Iranian Persian product
 * language: آیت rather than آیه, کوشش کنید rather than تلاش کنید, پروگرام for
 * the app. Established Arabic terms (سکون، شده، تنوین، قلقله، غنه، تجوید،
 * مخرج) are kept and explained in Dari where a lesson introduces them.
 *
 * The Quran itself is untouched by this file: its Arabic text, the ayah
 * recitations and the letter recordings are shared by every language.
 *
 * NOT YET REVIEWED BY A NATIVE SPEAKER. `nativeReviewed: false` in
 * shared/languages.ts records that.
 */
import type { LocaleLessons, LocaleManifest } from "../types";
import type { TranslatableStrings } from "../index";
import { QAIDA_LESSONS } from "../../shared/qaidaCurriculum";
import { promptsFromPhrasebook, type QaidaTextPack } from "../../shared/qaidaText";
import { SUPPORTED_LANGUAGES } from "../../shared/languages";

export const manifest: LocaleManifest = { ...SUPPORTED_LANGUAGES["fa-AF"] };

export const strings: TranslatableStrings = {
  "now.label": "حالا چه کنید",
  "now.place": "آیت {ayah} از {total}",
  "now.placeWord": "کلمهٔ {number}",
  "now.listening": "می‌شنوم…",
  "now.reviewing": "آنچه خواندید بررسی می‌شود…",
  "now.recordAgain": "این ضبط بررسی شده نتوانست",
  "now.unclear": "این به اندازهٔ کافی واضح نبود",
  "now.repeatWord": "کلمهٔ {number} را تکرار کنید",
  "now.repeatWordAgain": "همین کلمه دوباره — کلمهٔ {number}",
  "now.repeatWordSound": "کلمهٔ {number} را به دقت بشنوید، سپس تکرار کنید",
  "now.repeatAyah": "آیت {number} را دوباره بخوانید",
  "now.continueFromWord": "از کلمهٔ {number} ادامه دهید",
  "now.nextAyah": "آیت تمام شد — به آیت {number} بروید",
  "now.surahComplete": "به پایان این سوره رسیدید",
  "now.reviewToday": "امروز این آیت را مرور کنید",
  "now.listenFirst": "اول بشنوید، بعد آیت را بخوانید",
  "now.repeat": "تکرار کنید",
  "now.tryAgain": "دوباره کوشش کنید",
  "now.goToAyah": "به آیت {number} بروید",
  "now.stepsLabel": "چگونه تمرین کنید",

  "correction.label": "کلمه‌ای که باید اصلاح شود",
  "correction.notHeard": "این کلمه را واضح نشنیدم.",
  "correction.different": "این کلمه با کلمهٔ مورد انتظار فرق داشت.",
  "correction.sound": "کلمه‌ها درست بودند — این تنها یک ملاحظه دربارهٔ آوای همین کلمه است.",
  "correction.unsure": "این به اندازهٔ کافی واضح نبود که مطمئن شویم.",
  "correction.listen": "آیت را آهسته بشنوید",
  "correction.retry": "بشنوید، کلمه را تکرار کنید، سپس تمام آیت را بخوانید.",
  "correction.wordAt": "کلمهٔ {number}",

  // The exact-word card: the eyebrow above the Arabic, the steps beneath it,
  // and the honest note that no word-level recording exists to play.
  "correction.eyebrow": "نیاز به توجه",
  "correction.stepsLabel": "چه کار کنید",
  "correction.recordAgain": "دوباره ثبت کنید",
  "correction.referenceNote": "ثبت جداگانهٔ یک کلمه وجود ندارد، بنابراین تمام آیت آهسته پخش می‌شود.",
  "correction.after": "وقتی ثبت بعدی شما دیگر روی این کلمه نایستد، این کارت از بین می‌رود و شما پیش می‌روید.",
  "correction.listenAgain": "دوباره بشنوید",

  // The tier-two card when the decision named no word at all. Kept apart from
  // the wording above so an unreviewable attempt never reads as a mistake.
  "outcome.label": "این تلاش چگونه بود",
  "outcome.ayahHeadline": "تمام آیت را دوباره بخوانید",
  "outcome.ayahDetail": "هیچ کلمهٔ مشخصی نشانی نشد. تمام این تلاش به خواندن دوباره نیاز دارد.",
  "outcome.unclearHeadline": "نتوانستم این تلاش را با اطمینان بررسی کنم",
  "outcome.unclearDetail": "هیچ چیزی نادرست نشانی نشده است. یک بار بشنوید، سپس دوباره ثبت کنید.",
  "outcome.problemHeadline": "این ثبت بررسی نشد",
  "outcome.problemDetail": "ثبت به بررسی نرسید، بنابراین دربارهٔ خواندن شما هیچ داوری نشد.",
  "outcome.acceptedHeadline": "خوب است — ادامه بدهید.",
  "outcome.acceptedDetail": "این آیت پذیرفته شد. هر وقت آماده بودید پیش بروید.",
  "outcome.surahHeadline": "خوب است — به پایان این سوره رسیدید.",
  "outcome.surahDetail": "تمام آیت‌های این سوره خوانده شد.",

  // -- Study: practising one word ------------------------------------------
  // The guided lesson a learner is put through when one word needs another
  // attempt: hear it, say it, put it back in the ayah, carry on. None of this
  // wording claims anything about pronunciation quality — see
  // docs/ai-teacher-decisions.md for why that distinction is load-bearing.
  "lesson.label": "تمرین یک کلمه",
  "lesson.eyebrow": "نیاز به توجه",
  // The same card once the word has come through. See requirement 9 in
  // docs/live-tutor.md: only the current step may dominate the screen.
  "lesson.eyebrowResolved": "آن کلمه گذشت",
  "lesson.wordOf": "کلمهٔ {number} از {total}",
  "lesson.stepsLabel": "مرحله‌های این اصلاح",
  "lesson.stageHear": "بشنوید",
  "lesson.stageSay": "کلمه را بگویید",
  "lesson.stageRecite": "آیت را بخوانید",
  "lesson.stageContinue": "ادامه",
  "lesson.contextLabel": "جای این کلمه",
  "lesson.hearHeadline": "این کلمه را بشنوید، بعد بگویید",
  "lesson.hearDetail": "پیش از ادامه، تنها همین یک جا را تمرین می‌کنید.",
  "lesson.sayHeadline": "نوبت شماست — این کلمه را بگویید",
  "lesson.sayDetail": "فقط همین یک کلمه. آیت پس از آن می‌آید.",
  "lesson.notRecognisedDetail": "باز هم نتوانستم این کلمه را روشن تطبیق کنم. یک بار دیگر بشنوید و دوباره کوشش کنید.",
  "lesson.reciteHeadline": "حالا آن را دوباره در آیت بگذارید",
  "lesson.reciteDetail": "تمام آیت را بخوانید، با این کلمه در جای خودش.",
  "lesson.continueHeadline": "خوب است — آن کلمه دوباره در آیت است.",
  "lesson.continueDetail": "هر وقت آماده بودید ادامه بدهید.",
  "lesson.hearWord": "{word} را بشنوید",
  "lesson.sayWord": "{word} را بگویید",
  "lesson.reciteAyah": "تمام آیت را بخوانید",
  "lesson.continue": "ادامه",
  "lesson.stopRecording": "توقف",
  "lesson.checking": "این کلمه بررسی می‌شود…",
  "lesson.listening": "در حال شنیدن…",
  "lesson.recognised": "خوب است — این بار کلمهٔ نشانی‌شده را شنیدم.",
  "lesson.referenceNote": "این تمام آیت را آهسته پخش می‌کند: ثبت جداگانهٔ یک کلمه وجود ندارد.",

  // The per-word reference recitation. `lesson.hearWord` above names the word
  // itself; these are its states and the honest note about whose voice it is.
  "lesson.hearFullAyah": "تمام آیت را بشنوید",
  "lesson.wordLoading": "ثبت در راه است…",
  "lesson.wordPlaying": "قاری این کلمه را می‌خواند",
  "lesson.wordUnavailable": "ثبت این کلمه پخش نشد.",
  "lesson.playAyahInstead": "به جای آن تمام آیت را بشنوید",
  "lesson.wordReferenceNote": "یک تلاوت مرجع کلمه‌به‌کلمه — قاری آن با آیت بالا فرق دارد.",

  // -- Live Tutor: what the teacher says -----------------------------------
  // One short sentence per state. A teacher listens far more than they talk,
  // so none of these is a paragraph, and none of them claims anything about
  // pronunciation, makhraj or tajwid — see shared/tutorConversation.ts.
  "tutor.label": "استاد شما",
  "tutor.ready": "هر وقت آماده بودید شروع کنید.",
  "tutor.listening": "می‌شنوم.",
  "tutor.checking": "یک لحظه.",
  "tutor.wordMissed": "یک کلمه را جا انداختید. بشنوید.",
  "tutor.wordRecognised": "خوب است — کلمهٔ نشانی‌شده را شنیدم.",
  "tutor.reciteFullAyah": "حالا تمام آیت را بخوانید.",
  "tutor.offerHint": "راهنمایی می‌خواهید؟",
  "tutor.hintGiven": "از {word} شروع کنید.",
  "tutor.uncertain": "این تلاوت با اطمینان با آیه مطابقت نشد. یک بار دیگر کوشش کنید.",
  "tutor.paused": "وقت بگیرید. هر وقت خواستید بگویید ادامه بدهیم.",
  "tutor.finished": "خوب است. فعلاً همین‌جا بس می‌کنیم.",
  "tutor.stopped": "فعلاً متوقف شدیم.",
  "tutor.disconnected": "استاد شما قطع شد. می‌توانید ضبط را در پایین ادامه دهید.",

  // The two or three things offered at a time. Never all of them at once.
  "tutor.doStart": "شروع",
  // The end of the learner's turn — not pausing, and not stopping.
  "tutor.doDone": "تمام",
    "tutor.recordingNotApplied": "استاد شما آن ضبط را نگرفت. درس را دوباره آغاز کنید.",
  "tutor.doAgain": "دوباره",
  "tutor.doRepeatWord": "کلمه را بگویید",
  "tutor.doHearWord": "کلمه را بشنوید",
  "tutor.doHearAyah": "آیت را بشنوید",
  "tutor.doHint": "راهنمایی",
  "tutor.doFromBeginning": "از اول",
  "tutor.doContinue": "ادامه",
  "tutor.doPause": "توقف",
  "tutor.doResume": "ادامه بدهید",
  "tutor.doStop": "پایان",

  // Whose turn it is, and what the teacher is doing — said in words, so the
  // state does not depend on an animation or a colour.
  "tutor.turnTeacher": "استاد شما صحبت می‌کند",
  "tutor.turnLearner": "نوبت شماست",
  "tutor.presenceListening": "در حال شنیدن",
  "tutor.presenceThinking": "در حال بررسی",
  "tutor.presenceSpeaking": "در حال گفتن",
  "tutor.presenceWaiting": "منتظر شما",

  // Speaking to the teacher. Honest about not listening yet.
  "tutor.voiceOpen": "با استاد صحبت کنید",
  "tutor.voiceTitle": "صحبت با استاد",
  "tutor.voiceNotListening": "هنوز نه — استاد فعلاً به دستورهای گفتاری گوش نمی‌دهد. وقتی گوش داد، این‌ها چیزهایی است که خواهید توانست بگویید. خواندن شما هرگز دستور شمرده نمی‌شود.",
  "tutor.voiceClose": "بستن",
  "tutor.wordPosition": "کلمهٔ {number} از {total}",
  "tutor.detailsSummary": "استاد چه دید",

  // درس بدون دست: مایکروفون باز می‌ماند و شاگرد تنها تلاوت می‌کند.
  "handsfree.label": "استاد زنده",
  "handsfree.start": "استاد زنده را شروع کنید",
  "handsfree.privacy": "مایکروفون تنها در جریان همین نشست به کار می‌رود و پس از پایان رها می‌شود. در هیچ وقت دیگری نمی‌شنود.",
  "handsfree.stateIdle": "نمی‌شنود",
  "handsfree.stateListening": "می‌شنوم",
  "handsfree.stateSpeaking": "شما می‌گویید",
  "handsfree.stateChecking": "بررسی می‌کنم",
  "handsfree.stateTeacher": "استاد شما سخن می‌گوید",
  "handsfree.stateReciter": "قاری در حال تلاوت است",
  "handsfree.stateWaiting": "منتظر شما",
  "handsfree.statePaused": "متوقف شده",
  "handsfree.stateMicUnavailable": "مایکروفون در دسترس نیست",
  "handsfree.stateReconnect": "این درس باید دوباره آغاز شود",
  "handsfree.scopeWord": "تنها همان کلمه",
  "handsfree.scopeAyah": "تمام آیت",
  "handsfree.nowYouSayIt": "حالا شما بگویید.",
  "handsfree.listenToTheWord": "به کلمه گوش کنید.",
  "handsfree.goodContinue": "خوب است. ادامه بدهید.",
  "handsfree.carryOn": "از همان جایی که ایستادیم ادامه می‌دهیم.",
  "handsfree.finishTheAyah": "کم مانده است. آیت را تمام کنید.",
  "handsfree.pause": "توقف",
  "handsfree.resume": "ادامه",
  "handsfree.stop": "پایان",
  "handsfree.options": "اگر چیزی درست پیش نرفت",
  "handsfree.repeatTeacher": "دوباره بگویید",
  "handsfree.hearWordAgain": "کلمه را دوباره بشنوید",
  "handsfree.hearAyah": "آیت را بشنوید",
  "handsfree.hint": "یک راهنمایی بدهید",
  "handsfree.speakAloud": "بگذارید استاد بلند سخن بگوید",
  "handsfree.voiceShown": "نشان داده شد، نه گفته — این مرورگر برای زبان شما صدایی ندارد.",
  "handsfree.sessionLost": "درس از دست رفت. دوباره آغازش کنید تا از همین آیت ادامه یابد.",
  "handsfree.restart": "دوباره آغاز",
  "handsfree.micDenied": "به مایکروفون اجازه داده نشد؛ برای تمرین از دکمهٔ ثبت پایین کار بگیرید.",
  "handsfree.micMissing": "هیچ مایکروفونی یافت نشد؛ برای تمرین از دکمهٔ ثبت پایین کار بگیرید.",
  "handsfree.micSilent": "هیچ صدایی از مایکروفون به برنامه نمی‌رسد. برنامهٔ دیگری را که از آن استفاده می‌کند ببندید، یا گوشکی را جدا کنید، سپس «ادامه» را فشار دهید.",
  "handsfree.micUnsupported": "این مرورگر توان ثبت ندارد؛ برای تمرین از دکمهٔ ثبت پایین کار بگیرید.",
  "handsfree.vadUnsupported": "این مرورگر توان شنیدن پیوسته را ندارد؛ برای تمرین از دکمهٔ ثبت پایین کار بگیرید.",

  // A recording that matched too little of the ayah for any word to be judged.
  "outcome.unrelatedHeadline": "این ثبت به اندازهٔ کافی با آیت کنونی نخورد",
  "outcome.unrelatedDetail": "کلمه‌ها جداگانه بررسی نشدند. آیت را بشنوید، سپس دوباره ثبت کنید.",

  // Where the learner is in the surah. Not a score, and labelled so.
  "panel.placeInSurah": "جای شما در این سوره",
  "panel.placeNote": "نشان می‌دهد چقدر از سوره پیش رفته‌اید — نمرهٔ خواندن شما نیست.",

  "diagnostics.label": "بررسی تلاوت",
  "diagnostics.transcriptStatus": "متن",
  "diagnostics.matchCount": "همخوانی‌ها",
  "diagnostics.teacherReason": "دلیل استاد",
  "diagnostics.focus": "نشانه",
  "diagnostics.acoustic": "صدا",
  "diagnostics.available": "موجود",
  "diagnostics.unavailable": "ناموجود",
  "diagnostics.none": "هیچ",
  "diagnostics.yes": "بلی",
  "diagnostics.no": "نه",

  "step.showWord": "به کلمه نگاه کنید",
  "step.listen": "بشنوید",
  "step.repeatWord": "کلمه را تکرار کنید",
  "step.reciteAyah": "آیت را بخوانید",
  "step.recordAgain": "دوباره ضبط کنید",

  "study.hearReciter": "قاری را بشنوید",
  "study.reciterPlaying": "قاری در حال خواندن است",
  "study.record": "خواندن مرا ضبط کن",
  "study.stopRecording": "توقف و بررسی",
  "study.reviewing": "در حال بررسی…",
  "study.listenSlowly": "آهسته بشنوید",
  "study.previous": "قبلی",
  "study.next": "بعدی",
  "study.ayah": "آیت",
  "recorder.intro": "قاری را بشنوید، سپس خواندن خود را ضبط کنید.",
  "recorder.listening": "اکنون می‌شنوم. آیت را با آرامش بخوانید، سپس توقف و بررسی را فشار دهید.",
  "recorder.reviewing": "کلمه‌هایی که خواندید بررسی می‌شوند…",
  "recorder.reviewReady": "بررسی کلمه‌ها آماده است. قاری را دوباره بشنوید و جای نشانی‌شده را تکرار کنید.",
  "recorder.retryNow": "دوباره ضبط کنید",

  "mode.read": "خواندن",
  "mode.learn": "آموزش",
  "mode.study": "تمرین",
  "mode.memorise": "حفظ",
  "dock.read": "خواندن",
  "dock.practise": "تمرین",
  "dock.recall": "مرور",
  "notes.summary": "یادداشت‌های استاد",
  "notes.previousAttempt": "این یک تلاش قبلی را توصیف می‌کند — درس از آن زمان به پیش رفته است.",
  "language.label": "زبان برنامه",

  "mastery.new": "نو",
  "mastery.learning": "در حال آموختن",
  "mastery.needs_review": "نیاز به مرور",
  "mastery.strong": "قوی",
  "mastery.mastered": "کاملاً حفظ",

  "course.continue": "ادامه",
  "course.tryAgain": "دوباره کوشش کنید",
  "course.readAloud": "با صدای بلند خواندم",
  "course.completedBadge": "تکمیل شد",
  "course.locked": "اول درس‌های پیشین را تمام کنید",

  // -- Supporting interface -------------------------------------------------
  "nav.sectionLabel": "جای شما",
  "nav.today": "امروز",
  "nav.library": "کتابخانهٔ من",
  "nav.bookmarks": "نشانی‌شده‌ها",
  "nav.practiceTitle": "تمرین امروز",
  "nav.practiceCopy": "بشنوید، تکرار کنید، برگردید.",
  "nav.minutesShort": "دقیقه",
  "auth.signIn": "ورود",
  "auth.signOut": "خروج",
  "language.partial": "فقط رابط",
  "language.short": "زبان",
  "language.aiDrafted": "مسودهٔ هوش مصنوعی، از سوی گویندهٔ زبان بررسی نشده",
  "language.hint": "متن عربی و تلاوت در هر زبان یکسان می‌ماند.",
  "mode.label": "شیوهٔ خواندن",
  "mode.readCaption": "صفحه را دنبال کنید",
  "mode.learnCaption": "از حروف تا تلاوت",
  "mode.studyCaption": "تمرین با استاد",
  "mode.memoriseCaption": "بپوشانید، به یاد آورید، مرور کنید",
  "study.ayahOf": "از {total}",
  "study.lessonLabel": "درس تلاوت",
  "study.eyebrow": "تلاوت با راهنمایی",
  "study.heading": "بشنوید. تکرار کنید. مرور کنید.",
  "study.badge": "روش استاد",
  "study.stageListen": "بشنوید",
  "study.stageRepeat": "نوبت شما",
  "study.stageReview": "مرور",
  "study.chooseAyah": "آیت {number} را انتخاب کنید",
  "playback.previous": "آیت پیشین",
  "playback.next": "بعدی",
  "playback.listen": "بشنوید",
  "playback.pause": "توقف",
  "playback.place": "آیت {number} از {total}",
  "playback.keepPlaying": "ادامه بدهد",

  // -- Teacher notes --------------------------------------------------------
  "notes.observedLabel": "این کوشش چه نشان داد",
  "notes.observedMissing": "کلمهٔ {number} شنیده نشد.",
  "notes.observedReview": "کلمهٔ {number} طور دیگری آمد.",
  "notes.observedRecurring": "کلمهٔ {number} پیش از این هم کار می‌خواست.",
  "notes.observedExtra": "{count} کلمهٔ اضافی شنیده شد.",
  "notes.observedAcoustic": "دربارهٔ آوای کلمهٔ {number} یک مشاهده وجود دارد.",
  "notes.observedBoundary": "این‌ها مشاهده است، نه حکم بر تلاوت شما. اینکه چه کنید، همان یک راهنمایی بالاست.",
  "notes.hint": "نتیجهٔ شما، پیشینهٔ شما با این آیت، و برنامهٔ تمرین.",
  "notes.placeLabel": "کجا هستید",
  "notes.whyLabel": "چرا",

  // -- Memorisation and review ---------------------------------------------
  "memory.eyebrow": "این آیت تا اکنون",
  "memory.reviewToday": "مرور امروز است.",
  "memory.nextReview": "مرور بعدی: {date}.",
  "memory.none": "برای آغاز برنامهٔ مرور، این آیت را یک بار بخوانید.",
  "memory.repeatedOmission": "کلمهٔ {number} اینجا اغلب از قلم می‌افتد.",
  "memory.repeatedSubstitution": "کلمهٔ {number} بارها نیاز به مرور دارد.",
  "memory.streak": "{count} مرور پیاپی بدون اشتباه",
  "memory.overview": "{due} امروز · {weak} نیاز به مرور · {strong} قوی",
  "memory.practiceNext": "تمرین بعدی",
  "memory.nextIs": "سورهٔ {surah}، آیت {ayah}",
  "memory.startNew": "آیت تازه را آغاز کنید",

  // -- Where you are (secondary detail) -------------------------------------
  "follow.label": "کجا هستید",
  "follow.eyebrow": "جای شما",
  "follow.ayah": "آیت {number}",
  "follow.stateFollowing": "ادامه",
  "follow.stateCorrecting": "دوباره کوشش",
  "follow.stateUncertain": "مطمئن نیست",
  "follow.stateCompleted": "تمام",
  "follow.continueAt": "از کلمهٔ {number} ادامه دهید.",
  "follow.surahComplete": "به پایان این سوره رسیدید.",
  "follow.correctionFocus": "نخست به کلمهٔ {number} برگردید:",
  "follow.moveToAyah": "با آیت {number} ادامه دهید",
  "follow.stayOnAyah": "آیت {number} را دوباره بخوانید",
  "follow.reasonNoTranscript": "چیز قابل استفاده‌ای شنیده نشد، پس جای شما تغییر نکرد.",
  "follow.reasonTooLittleEvidence": "از این آیت آنقدر شناخته نشد که جای شما پیش برود.",
  "follow.reasonNoisyTranscript": "ضبط کلمه‌های زیادی داشت که از این آیت نیست، پس جای شما تغییر نکرد. در جای آرام‌تر دوباره کوشش کنید.",
  "follow.reasonPreviousAyah": "این با آیت پیشین می‌خواند، پس جای شما روی همین آیت نگه داشته شد.",
  "follow.reasonNextAyahEarly": "این آغاز آیت بعدی بود. نخست همین را تمام کنید.",
  "follow.reasonPartialProgress": "بخشی از آیت شناخته شد. از کلمهٔ زیر ادامه دهید.",
  "follow.reasonMistakeToCorrect": "آیت از کلمه‌ای گذشت که نخواند. به کلمهٔ زیر برگردید.",
  "follow.reasonAyahCompleted": "این آیت تا پایان خوانده شد.",
  "follow.reasonSurahCompleted": "آن آخرین آیت این سوره بود.",
  "follow.boundary": "جای شما تنها از روی کلمه‌های شناخته‌شده در متن نگه داشته می‌شود. این دربارهٔ تجوید، مخرج، مد، لحن یا آهنگ چیزی نمی‌گوید.",

  // -- Recorder -------------------------------------------------------------
  "recorder.listenSlow": "آهسته بشنوید. به هر کلمه توجه کنید، سپس تکرار کنید.",
  "recorder.listenOnce": "یک بار کامل بشنوید. وقتی آماده شدید، نوبت شماست.",
  "recorder.audioFailed": "صدا آغاز نشد. آواز دستگاه خود را ببینید، سپس دوباره کوشش کنید.",
  "recorder.retry": "نخست یک بار دیگر بشنوید، سپس آیت را با صدای خود تکرار کنید.",

  // -- Shell, reader and playback -------------------------------------------
  "app.tagline": "پلان خواندن",
  "nav.primaryLabel": "منوی اصلی",
  "reader.eyebrow": "قرآن",
  "reader.surahLabel": "سوره",
  "reader.juzLabel": "پاره",
  "reader.juzNumbered": "پارهٔ {number}",
  "reader.reciterLabel": "قاری",
  "reader.translationLabel": "ترجمه",
  "reader.loadingTranslations": "ترجمه‌ها می‌آیند…",
  "reader.surahSearch": "جستجوی سوره‌ها…",
  "reader.surahNoMatch": "هیچ سوره‌ای با این جور نمی‌خورد.",
  "reader.translationUnavailable": "فهرست ترجمه‌ها به دست نیامد. ترجمهٔ انگلیسی پیش‌فرض نشان داده می‌شود.",
  "reader.searchLabel": "جستجو در قرآن",
  "reader.settingsLabel": "تنظیمات خواندن",
  "reader.loadingSurahs": "سوره‌ها می‌آیند…",
  "reader.loadingReciters": "قاری‌ها می‌آیند…",
  "reader.noReciters": "صدای هیچ قاری موجود نیست",
  "reader.reciterUnavailable": "{reciter} (صدا موجود نیست)",
  "reader.makki": "مکی",
  "reader.madani": "مدنی",
  "reader.ayahCount": "{count} آیت",
  "reader.versesLabel": "آیت‌های سورهٔ {surah}",
  "reader.footerHint": "بالای یک آیت بزنید، بعد به بخش تمرین بروید تا آن را بشنوید و تکرار کنید.",
  "reader.showMeaning": "معنا را نشان بده",
  "reader.hideMeaning": "معنا را پنهان کن",
  "reader.surahBeginning": "آغاز سوره",
  "reader.previousAyah": "آیت پیشین",
  "reader.nextAyah": "آیت بعدی",
  "reader.pageNumber": "صفحهٔ {page} از {total}",
  "reader.pagesLabel": "صفحه‌ها",
  "reader.previousPage": "صفحهٔ پیشین",
  "reader.nextPage": "صفحهٔ بعدی",
  "reader.continuousScroll": "پیمایش پیوسته",
  "credits.label": "منابع",
  "credits.quranData": "داده‌های قرآن را {source} فراهم کرده است",
  "credits.pages": "مرز صفحه‌ها و پاره‌ها از {source} گرفته شده است",
  "reader.chapterCopy": "آیت را بخوانید، از قاری بشنوید، خودتان تکرار کنید، بعد به آرامی به همان جایی برگردید که تمرین می‌خواهد.",
  "reader.loading": "در حال آمدن…",
  "playback.label": "پخش آیت",
  "playback.noAudio": "این قاری برای این آیت ضبطی ندارد. قاری دیگری را انتخاب کنید.",
  "playback.audioFailed": "صدای {reciter} موجود نیست. این ضبط پخش شده نتوانست — قاری دیگری را انتخاب کنید.",
  "content.loading": "متن قرآن و تلاوت می‌آید…",
  "content.retry": "دوباره کوشش کنید",

  // -- Learn: levels and the qaida overview ---------------------------------
  "learn.heading": "راه یادگیری قرآن شما",
  "learn.eyebrow": "در سطح خودتان یاد بگیرید",
  "learn.copy": "از الفبا و شکل‌های وصل شروع کنید، بعد با یک استاد واجد شرایط به قواعد تلاوت بروید.",
  "learn.paceEyebrow": "سرعت خود را انتخاب کنید",
  "learn.paceHeading": "از نخستین حروف تا تلاوت با دقت.",
  "learn.levelsLabel": "سطح‌های یادگیری",
  "learn.percentComplete": "{percent}% تکمیل",
  "learn.level.qaida": "قاعده",
  "learn.level.qaidaSummary": "حروف عربی، مخرج‌ها، حرکت‌های کوتاه و شکل‌های وصل.",
  "learn.level.qaidaCue": "حروف و وصل",
  "learn.level.tajweed": "تجوید",
  "learn.level.tajweedSummary": "قواعد تلاوت — مد، غنه و وقف — با دقت تمرین می‌شود.",
  "learn.level.tajweedCue": "قواعد تلاوت",
  "qaida.eyebrow": "قاعده · درس اول",
  "qaida.heading": "پیش از کلمه‌ها، حروف.",
  "qaida.copy": "یک‌یک حرف را یاد بگیرید، صدایش را بشنوید، بعد با استاد تمرین کنید.",
  "qaida.practisedCount": "تمرین‌شده · {percent}%",
  "qaida.alphabetLabel": "الفبای عربی",
  "qaida.writtenAs": "نوشته می‌شود {transliteration} · {sound}",
  "qaida.playLetter": "حرف",
  "qaida.playLetterLabel": "{letter} را تنها پخش کن",
  "qaida.playHarakatLabel": "{letter} را با {harakat} پخش کن",
  "qaida.markPractised": "تمرین‌شده نشانی کنید",
  "qaida.practised": "تمرین‌شده",
  "qaida.nextLetter": "حرف بعدی",
  "qaida.listenLetter": "این حرف را بشنوید",
  "qaida.audioLoading": "ضبط می‌آید…",
  "qaida.audioRetry": "دوباره پخش کن",
  "qaida.audioIdle":
    "یک حرف را انتخاب کنید، تنها یا با حرکت. اینجا تنها ثبت‌هایی پخش می‌شود که استاد واجد شرایط تأیید کرده باشد — بقیه هنوز آماده نیست.",
  "qaida.audioPlaying": "ضبط قاری پخش می‌شود.",
  "qaida.audioUnavailable":
    "این ثبت هنوز افزوده نشده است. صدای مرجع قاعده را استاد واجد شرایط ثبت می‌کند و پیش از شنیدن تأیید می‌شود — برنامه به جای آن عربی را با صدای ساختگی نمی‌خواند.",
  "qaida.audioAttribution": "صدای حروف را {source} ساخته است، تا زمانی که ضبط‌های یک قاری جای آن را بگیرد.",
  "qaida.audioIdlePlaceholder": "حرف را تنها یا با یک حرکت انتخاب کنید تا بشنوید. این صدا ساختگی است، از قاری نیست.",
  "qaida.audioPlayingPlaceholder": "یک صدای ساختگی پخش می‌شود، نه ضبط قاری.",
  "qaida.audioUnavailablePlaceholder": "این قطعه هنوز ساخته نشده است. پروگرام به جایش عربی را با صدای ساختگی انگلیسی نمی‌خواند — انگلیسی چند تا از این صداها را اصلاً ادا کرده نمی‌تواند.",
  "qaida.audioFormUnavailable": "این مجموعه فقط حروف تنها را دارد. شکل‌های حرکت‌دار با مجموعهٔ قاری می‌آیند — پروگرام صدای دیگری را به جای آن‌ها نمی‌گذارد.",
  "qaida.quickCheck": "بررسی کوتاه",
  "qaida.quickCheckPrompt": "این کدام حرف است؟",
  "qaida.quickCheckCorrect": "درست است. وقتی آن را با استاد خود گفتید، می‌توانید این حرف را تمرین‌شده نشانی کنید.",
  "qaida.quickCheckRetry": "هنوز نه. به شکل حرف نگاه کنید، حرف را دوباره پخش کنید و یک بار دیگر کوشش کنید.",
  "qaida.boundary": "به صدای حروف تنها نمرهٔ خودکار داده نمی‌شود. هوش مصنوعی می‌تواند تمرین شما را منظم کند، اما ادا و مخرج را باید یک استاد واجد شرایط تأیید کند.",
  "harakat.fatha": "فتحه (زبر)",
  "harakat.fathaHint": "اَ کوتاه",
  "harakat.kasra": "کسره (زیر)",
  "harakat.kasraHint": "اِ کوتاه",
  "harakat.damma": "ضمه (پیش)",
  "harakat.dammaHint": "اُ کوتاه",
  "qaida.openFirstAyah": "تمرین آیت اول را باز کنید",
  "tajweed.eyebrow": "راه تجوید",
  "tajweed.heading": "قواعد تلاوت، هر بار یک بازگشت با دقت.",
  "tajweed.copy": "از یک قاری واجد شرایط بشنوید، تکرار کنید، کلماتی را که ضبط شما گرفت ببینید، و برای اصلاح تجوید نزد استاد خود برگردید.",
  "tajweed.principleAudio": "صدای قاری واقعی",
  "tajweed.principleReview": "بررسی کلمات با هوش مصنوعی",
  "tajweed.principleTeacher": "تجوید تأییدشده توسط استاد",
  "tajweed.begin": "تلاوت با راهنمایی را شروع کنید",
  "study.stageLabel": "مرحلهٔ فعلی: {stage}",

  // -- The Qaida course chrome ----------------------------------------------
  "course.eyebrow": "کورس قاعده",
  "course.levelLabel": "سطح {order} — {title}",
  "course.percentComplete": "{percent}% کورس",
  "course.levelsLabel": "سطح‌های کورس",
  "course.levelProgress": "{done} / {total} درس",
  "course.lessonPosition": "درس {number} از {total}",
  "course.stagesLabel": "این درس چگونه پیش می‌رود",
  "course.stageLearn": "یادگیری",
  "course.stageListen": "شنیدن",
  "course.stageRecognize": "شناختن",
  "course.stageRepeat": "تکرار",
  "course.stageRead": "خواندن",
  "course.stageCheck": "بررسی",
  "course.stageComplete": "تکمیل",
  "course.examplesLabel": "نمونه‌ها",
  "course.teachingSummary": "این درس چه می‌آموزد",
  "course.quranBadge": "قرآن {reference}",
  "course.teachingBadge": "نمونهٔ آموزشی",
  "course.exerciseLabel": "تمرین",
  "course.exerciseProgress": "سوال {number} از {total}",
  "course.playAudio": "نمونه را پخش کن",
  "course.audioUnavailable": "برای این شکل هنوز هیچ ضبط نمونه‌ای موجود نیست.",
  "course.quranWordNote": "تلاوت مرجع همین کلمه، کلمه به کلمه.",
  "course.correct": "درست است.",
  "course.retry": "هنوز درست نیست. دوباره نگاه کنید و یک بار دیگر کوشش کنید.",
  "course.letterReference": "فهرست حروف",
  "course.letterReferenceHint": "هر ۲۸ حرف، با ضبط یک قاری برای هر کدام.",
  "course.openInStudy": "{reference} را در بخش تمرین باز کن",
  "course.lessonComplete": "درس تمام شد.",
  "course.nextLesson": "بعدی: {title}",
  "course.finishCourse": "کورس را تمام کنید",
  "course.practiseAgain": "این درس را دوباره تمرین کنید",
  "course.courseComplete": "این تمام قاعده بود. در بخش تمرین ادامه دهید، جایی که اول قاری می‌خواند و بعد ضبط شما کلمه به کلمه بررسی می‌شود.",
  "course.lessonListLabel": "درس‌های این سطح",
  "course.reviewLesson": "مرور",

  // -- Recorder, live guidance and the practice plan ------------------------
  "recorder.noLiveGuide": "ضبط کردن ممکن است. راهنمایی زنده تنها در براوزرهایی کار می‌کند که شناخت گفتار عربی دارند؛ ضبط شما در هر صورت پس از توقف بررسی می‌شود.",
  "recorder.liveGuidePaused": "راهنمایی زنده متوقف شد، اما ضبط شما پس از توقف باز هم بررسی کلمات را می‌گیرد.",
  "recorder.reviewFailed": "این ضبط بررسی شده نتوانست. لطفاً یک قطعهٔ کوتاه‌تر کوشش کنید.",
  "recorder.rateLimited": "شما در مدت کوتاه چند بار کوشش بررسی کردید. یک دقیقه صبر کنید، سپس آیت را دوباره بخوانید.",
  "recorder.connectionFailed": "درخواست بررسی به سرور نرسید. اتصال خود را بررسی کنید و دوباره تلاش کنید.",
  "recorder.temporarilyUnavailable": "بررسی موقتاً در دسترس نیست. جای شما نگه داشته شده است. لطفاً کمی بعد دوباره کوشش کنید.",
  "recorder.empty": "هیچ صدایی گرفته نشد. دسترسی مایکروفون را ببینید، بعد آیت را دوباره ضبط کنید.",
  "recorder.tooLarge": "این ضبط {size} MB است و از حد {limit} MB بالاتر می‌رود، بنابراین برای بررسی فرستاده نشد. یک آیت را به آرامی ضبط کنید و دوباره کوشش کنید.",
  "recorder.approachingLimit": "این ضبط دارد طولانی می‌شود. آیت را زود تمام کنید و زود متوقف شوید — ضبطی که خیلی بزرگ شود برای بررسی فرستاده نمی‌شود.",
  "recorder.noRecorder": "این براوزر صدا ضبط کرده نمی‌تواند. لطفاً یک براوزر نو استفاده کنید و به مایکروفون اجازه بدهید.",
  "recorder.noMicrophone": "به مایکروفون اجازه داده نشد. در تنظیمات براوزر اجازه بدهید، بعد دوباره کوشش کنید.",
  "live.guideTitle": "راهنمای زندهٔ کلمات",
  "live.heardTitle": "براوزر شما چه شنید",
  "live.source": "شناخت گفتار دستگاه",
  "live.waiting": "منتظر صدای شما",
  "coach.contextLabel": "پلان تمرین با راهنمایی هوش مصنوعی",
  "coach.contextEyebrow": "پلان تمرین",
  "coach.practiceLoopLabel": "دور تمرین",
  "coach.reviewPlanLabel": "پلان تمرینی که در این بررسی به کار رفت",
  "coach.reviewPlanEyebrow": "راهنمای تمرین هوش مصنوعی",

  // -- The coaching plan, by learning level ---------------------------------
  "plan.qaida.title": "قاعده",
  "plan.qaida.focus": "حروف، مخرج‌ها، حرکت‌های کوتاه و شکل‌های وصل",
  "plan.qaida.lessonGoal": "شناخت حروف و عادت شنیدن و تکرار را محکم کنید، بعد حروف را در کلمات وصل کنید.",
  "plan.qaida.boundary": "ادا و مخرج حروف تنها را باید یک استاد واجد شرایط تأیید کند.",
  "plan.qaida.loopListen": "بشنوید",
  "plan.qaida.loopIdentify": "بشناسید",
  "plan.qaida.loopJoin": "وصل کنید",
  "plan.qaida.loopRepeat": "تکرار کنید",
  "plan.qaida.loopReview": "مرور کنید",
  "plan.qaida.afterRecordingCue": "مرور کلمات را دعوت به تمرین بگیرید، بعد پیش از تکرار، قاری واجد شرایط را دوباره گوش کنید.",
  "plan.tajweed.title": "تجوید",
  "plan.tajweed.focus": "قواعد تلاوت — مد، غنه و وقف — با راهنمایی استاد",
  "plan.tajweed.lessonGoal": "با تکرار سنجیده بخوانید و جایی را پیدا کنید که به تمرین زیر نظر استاد نیاز دارد.",
  "plan.tajweed.boundary": "تجوید، مخرج، مد، وقف، لحن و درستی دینی را تنها یک استاد واجد شرایط تأیید کرده می‌تواند.",
  "plan.tajweed.loopRecall": "به یاد بیاورید",
  "plan.tajweed.loopRecord": "ضبط کنید",
  "plan.tajweed.loopLocate": "جای بازگشت را پیدا کنید",
  "plan.tajweed.loopTeacher": "با استاد تکرار کنید",
  "plan.tajweed.afterRecordingCue": "با مرور، کلمه‌ای را که جا مانده یا نامطمئن است پیدا کنید، بعد آن بازگشت را با استاد واجد شرایط برای اصلاح تجوید تمرین کنید.",

  // -- Review feedback ------------------------------------------------------
  "feedback.available": "کلمات شناخته‌شده",
  "feedback.unavailable": "بررسی شده نتوانست",
  "feedback.matched": "از این آیت شناخته شد",
  "feedback.notRecognised": "این سرویس هیچ کلمهٔ عربی را نشناخت",
  "feedback.coachEyebrow": "راهنمای صوتی هوش مصنوعی",
  "feedback.coachCopy": "راهنمایی تمرین را بشنوید، بعد برای عربی قرآنی از قاری واجد شرایط استفاده کنید.",
  "feedback.playGuidance": "راهنمایی را پخش کن",
  "feedback.transcriptionFailed": "این ضبط بررسی شده نتوانست — سرویس شناخت گفتار جواب نداد. اتصال خود را ببینید، بعد آیت را دوباره ضبط کنید.",
  "feedback.noArabicReturned": "در این ضبط هیچ کلمهٔ عربی شناخته نشد. در جای آرام‌تر و با مایکروفون نزدیک دوباره کوشش کنید.",
  "feedback.reviewUnavailable": "ضبط ذخیره شد، اما این جواب از یک ارزیابی معتبر کلمه به کلمه پشتیبانی کرده نمی‌تواند. قاری واجد شرایط را دوباره بشنوید و در جای آرام‌تر کوشش کنید؛ برای ادا و تجوید نزد استاد بروید.",
  "feedback.wordIndex": "کلمهٔ {number}",
  "feedback.extra": "اضافی",
  "feedback.missing": "شنیده نشد",
  "feedback.review": "مرور",
  "feedback.allMatched": "در این ضبط هر کلمهٔ انتظارشده شناخته شد.",
  "feedback.readAloudToggle": "راهنمایی نو را بلند بخوان",
  "feedback.tryAgain": "بشنوید و دوباره کوشش کنید",
  "feedback.acousticLabel": "مشاهدات صوتی",
  "feedback.acousticAvailable": "مشاهدهٔ تمرینی مشروط به اطمینان",
  "feedback.acousticAbstained": "بررسی صوتی شنید، اما آن‌قدر مطمئن نبود که اصلاحی پیشنهاد کند.",
  "feedback.acousticUnavailable": "بررسی صوتی تخصصی در دسترس نیست. بررسی کلمات شما باز هم آماده است.",
  "attemptFailure.micTooQuiet": "میکروفون شما صدا را گرفت، اما آن‌قدر ضعیف بود که بررسی نشد. به میکروفون نزدیک‌تر شوید و دوباره کوشش کنید.",
  "attemptFailure.uncertainVerseMatch": "ضبط شما رسید، اما نتوانست با اطمینان با این آیه مطابقت داده شود، پس جایگاه شما تغییر نکرد. آیه را دوباره بگویید.",
  "validation.micPassed": "موفق شد: {browser} یک سیگنال صوتی واقعی ثبت کرد.",
  "validation.micNoAudio": "ناموفق شد: ضبط‌کننده هیچ داده صوتی قابل استفاده تولید نکرد.",
  "validation.micTooQuiet": "ناموفق شد: صدا ضبط شد، اما سیگنال میکروفون بسیار ضعیف بود.",
  "validation.micError": "بررسی اولیه میکروفون ناموفق شد ({name}). دسترسی‌های میکروفون {browser} را بررسی کنید و دوباره کوشش کنید.",
  "feedback.acousticConfidence": "اطمینان صوتی: {percent}%",
  "feedback.acousticPhoneme": "توجه به صدا",
  "feedback.acousticVowelLength": "توجه به درازی حرکت",
  "feedback.acousticPause": "توجه به وقف",
  "feedback.acousticTajweed": "توجه به قاعده",
  "feedback.acousticBoundary": "این را تنها راهنمایی تمرین بگیرید. تجوید، مخرج و درستی دینی را باید یک استاد واجد شرایط تأیید کند.",

  // -- Server-generated coach text (resolved in the learner's language) ------
  "feedback.coachPerfectEncouragement": "همه کلمات مورد انتظار شناخته شدند. همان آهنگ آرام را نگه دارید و یک بار دیگر تکرار کنید.",
  "feedback.coachGoodEncouragement": "تلاش خوبی بود. آیت را یکجا نگه دارید، بعد تنها به کلمه‌ای برگردید که برای مرور نشانی شده است.",
  "feedback.coachPerfectSpoken": "هر کلمهٔ مورد انتظار شناخته شد. {nextStep}",
  "feedback.coachGoodSpoken": "تلاش خوبی بود. {nextStep}",
  "feedback.nextStepRepeatFromWord": "مرجع را آهسته گوش کنید، بعد از کلمهٔ {word} تکرار کنید.",
  "feedback.nextStepReplayReference": "مرجع را یک بار با آهنگ آهسته‌تر گوش کنید، بعد آیت را با همان وقف‌ها تکرار کنید.",
  "feedback.focusedInvalidEncouragement": "این تلاش متمرکز به کلمهٔ نشانی‌شده وصل شده نتوانست.",
  "feedback.focusedInvalidNextStep": "به آیت جاری برگردید و کلمهٔ نشانی‌شدهٔ خود را دوباره انتخاب کنید.",
  "feedback.focusedInvalidSpoken": "کلمهٔ نشانی‌شده تأیید شده نتوانست. به آیت جاری برگردید و دوباره کوشش کنید.",
  "feedback.reviewFocusedTargetInvalid": "هدف اصلاح با آیت جاری مطابقت نداشت.",
  "feedback.unavailableEncouragement": "ضبط شما رسید، اما برای این تلاش نتیجهٔ قابل اعتماد کلمه‌به‌کلمه در دسترس نیست.",
  "feedback.unavailableSpoken": "برای این تلاش نتیجهٔ قابل اعتماد کلمه‌به‌کلمه در دسترس نیست. یک بار دیگر گوش کنید، بعد در جای آرام دوباره ضبط کنید.",
  "feedback.transcriptionFailedNextStep": "اتصال و مایکروفون خود را بررسی کنید، بعد آیت را دوباره ضبط کنید. این بررسی کامل شده نتوانست، اما حالا می‌توانید دوباره کوشش کنید.",
  "feedback.noArabicNextStep": "آیت را در جای آرام دوباره بخوانید. مایکروفون را نزدیک نگه دارید و یک آیت را با آهنگ آرام بخوانید.",
  "feedback.focusedRecognisedNext": "کلمهٔ هدف مورد انتظار در متن شناخته شد. حالا آیت کامل را بخوانید.",
  "feedback.focusedNotRecognisedNext": "کلمهٔ هدف مورد انتظار شناخته نشد. کلمهٔ نشانی‌شده را گوش کنید، بعد تنها همان کلمه را دوباره بگویید.",
  "feedback.focusedUnclearNext": "متن متمرکز روشن نبود. کلمهٔ نشانی‌شده را نگه دارید و دوباره همان کلمه را بگویید.",
  "feedback.focusedRecognisedEncouragement": "کلمهٔ مورد انتظار شناخته شد.",
  "feedback.focusedKeepFocusedEncouragement": "اصلاح را بر کلمهٔ نشانی‌شده متمرکز نگه دارید.",
  "feedback.reviewFocusedUnclear": "متن متمرکز شواهد روشنی دربارهٔ کلمهٔ هدف ارائه نکرد.",
  "feedback.noteFocusedTargetInvalid": "هیچ صدا، متن، یافتهٔ صوتی یا نمرهٔ آیتی ارزیابی نشد، چون هدف اصلاح متمرکز نامعتبر بود.",
  "feedback.noteFocusedTargetActive": "هدف متمرکز فعال می‌ماند. نمرهٔ آیتی حساب نشد و هیچ ادعای صوتی یا تلفظی صورت نگرفت.",
  "feedback.noteNoWordScore": "برای این تلاش نمرهٔ کلمه‌ای حساب نشد. برنامه دکمه‌های ضبط را نگه می‌دارد تا فوراً دوباره کوشش کنید.",
  "feedback.noteFocusedChecks": "این نتیجهٔ متمرکز تنها بررسی می‌کند که آیا کلمهٔ مورد انتظار در رونویسی شناخته شده است یا نه. نمرهٔ آیتی حساب نمی‌کند و تلفظ، تجوید، مخرج، مد، غنه یا حرکات را به‌صورت صوتی ارزیابی نمی‌کند.",
  "feedback.noteAyahAcoustic": "یادآوری کلمات بر رونویسی گفتار استوار است. مشاهدهٔ صوتی اضافی، راهنمایی تمرینیِ مشروط به اطمینان است، نه تأیید تجوید، مخارج، لحن، درستی دینی یا جایگزین استاد واجد شرایط.",
  "feedback.noteAyahTranscription": "این کمکِ یادآوری کلمات بر پایهٔ رونویسی گفتار است. تجوید، مخارج، طول مصوت‌ها، لحن را قضاوت نمی‌کند و جایگزین استاد واجد شرایط نیست.",

  // -- Memorise, side panel and the rest ------------------------------------
  "memorise.eyebrow": "به آرامی به یاد بیاورید",
  "memorise.place": "آیت {number} از {total}",
  "memorise.prompt": "بلند بخوانید، بعد بگذارید دور استاد جای شما را بررسی کند.",
  "memorise.covered": "آیت پوشانده شده است",
  "memorise.meaningHidden": "برای تمرکز بیشتر، معنا پنهان است.",
  "memorise.reveal": "آیت را نشان بده",
  "memorise.cover": "آیت را بپوشان",
  "memorise.toggleMeaning": "نشان دادن یا پنهان کردن معنا",
  "memorise.practise": "بلند تمرین کنید",
  "memorise.practiseAyah": "آیت {number} را تمرین کنید",
  "panel.label": "جزئیات آیت انتخاب‌شده",
  "panel.keepPlace": "جای خود را نگه دارید",
  "panel.save": "ذخیره",
  "panel.saved": "ذخیره شد",
  "panel.savedPlace": "{surah}، آیه {ayah}",
  "panel.savedPlaceGo": "به آنجا برو",
  "panel.openPlace": "جای خود را نگه دارید",
  "panel.closeLabel": "پنل را ببند",
  "panel.audioPlaying": "صدای قاری پخش می‌شود",
  "panel.listenRepeat": "بشنوید و تکرار کنید",
  "panel.reciterFallback": "قاری",
  "panel.ayahNumber": "آیت {number}",
  "panel.listenSelected": "آیت انتخاب‌شده را بشنوید",
  "panel.playingReciter": "قاری پخش می‌شود",
  "panel.audioNote": "صدای قاری واقعی با آواز کامل دستگاه. برای تمرین بهتر از هدفون استفاده کنید.",
  "panel.sequenceEyebrow": "ترتیب امروز",
  "panel.sequenceCopy": "آیت را یک بار بشنوید، با صدای خود تکرار کنید، بعد به آرامی به همان یک جایی برگردید که تمرین می‌خواهد.",
  "panel.thisReading": "این خواندن",
  "panel.progressNote": "یک تکرار با دقت هم پیشرفت مفید است.",
  "dock.label": "کارهای خواندن در موبایل",
  "notFound.title": "صفحه پیدا نشد",
  "notFound.copy": "ببخشید، صفحه‌ای که می‌گردید وجود ندارد. شاید انتقال یافته یا حذف شده باشد.",
  "notFound.goHome": "به صفحهٔ اصلی بروید",
};

export const lessons: LocaleLessons = {
  letters: {
    alif: { articulation: "گلو باز است و هیچ تنگی ندارد. حرکت را می‌گیرد و آوای خود را نمی‌افزاید.", tip: "دهان را آرام و آوا را پاک نگه دارید." },
    ba: { articulation: "هر دو لب به هم می‌آید و سپس با آوایی سبک باز می‌شود.", tip: "لب‌ها پاک باز شود — پس از آن دمیدن نباشد." },
    ta: { articulation: "نوک زبان به بیخ دندان‌های بالا می‌رسد، بدون آوا.", tip: "سبک‌تر و پیش‌تر از ط." },
    tha: { articulation: "نوک زبان لبهٔ دندان‌های بالا را می‌گیرد و هوا از رویش می‌گذرد.", tip: "آوایی نازک و سبک." },
    jeem: { articulation: "میان زبان به سقف دهان بلند می‌شود و با آوا رها می‌گردد.", tip: "لحظه‌ای نگه دارید؛ آوای شتاب‌زده نیست." },
    hha: { articulation: "از میان گلو، دَمی نیرومند و بی‌آوا و بدون خراش.", tip: "از ه جداست، که نرم‌تر و پایین‌تر است." },
    kha: { articulation: "از بالای گلو، با آوایی خراشیده.", tip: "سنگین‌تر از ح و آشکارا خشن‌تر." },
    dal: { articulation: "نوک زبان به بیخ دندان‌های بالا می‌رسد، با آوا.", tip: "جفت آوادار ت." },
    dhal: { articulation: "نوک زبان لبهٔ دندان‌های بالا را می‌گیرد، با آوا.", tip: "همان جای ث، اما با آوا." },
    ra: { articulation: "نوک زبان پشت دندان‌های بالا یک ضربهٔ سبک می‌زند.", tip: "یک ضربهٔ سبک، نه غلتاندن دراز." },
    zay: { articulation: "نوک زبان پشت دندان‌های پایین است و سوتی آوادار می‌گذرد.", tip: "نازک و سبک، نه سنگین." },
    seen: { articulation: "سوتی نازک و بی‌آوا با نوک زبان پشت دندان‌های پایین.", tip: "دهان را هموار نگه دارید؛ ص جفت سنگین آن است." },
    sheen: { articulation: "هوا بر پهنای زبان پخش می‌شود و می‌گذرد.", tip: "پهن‌تر و نرم‌تر از س." },
    sad: { articulation: "همان جای س، اما زبان بلند و دهان پر.", tip: "آوای سنگین؛ با س بسنجید." },
    dad: { articulation: "کنارهٔ زبان به دندان‌های آسیای بالا می‌رسد و آوا سنگین می‌ماند.", tip: "حرف ویژهٔ عربی؛ از استاد بشنوید و بیاموزید." },
    tta: { articulation: "همان جای ت، اما زبان بلند و آوا سنگین.", tip: "جفت سنگین ت." },
    zza: { articulation: "همان جای ذ، اما زبان بلند و آوا سنگین.", tip: "جفت سنگین ذ." },
    ayn: { articulation: "از میان گلو، با آوا و باز.", tip: "ژرف‌تر و نرم‌تر از همزه." },
    ghayn: { articulation: "از بالای گلو، با آوا.", tip: "جفت آوادار خ." },
    fa: { articulation: "لب پایین به دندان‌های بالا می‌رسد و هوا می‌گذرد.", tip: "سبک و پاک." },
    qaf: { articulation: "پس زبان نزدیک گلو بالا می‌رود.", tip: "پس‌تر و سنگین‌تر از ک." },
    kaf: { articulation: "پس زبان به سقف نرم دهان می‌رسد.", tip: "پیش‌تر و سبک‌تر از ق." },
    lam: { articulation: "نوک زبان پشت دندان‌های بالا می‌رسد و هوا از کناره‌ها می‌گذرد.", tip: "سبک، جز در جاهای ویژهٔ لفظ جلاله." },
    meem: { articulation: "هر دو لب بسته می‌شود و آوا از بینی بیرون می‌آید.", tip: "لب‌ها را به نرمی بسته نگه دارید." },
    noon: { articulation: "نوک زبان پشت دندان‌های بالا می‌رسد و آوا از بینی بیرون می‌آید.", tip: "مانند م، اما لب‌ها باز." },
    ha: { articulation: "از ژرفای گلو، دَمی نرم.", tip: "نازک‌تر و نرم‌تر از ح." },
    waw: { articulation: "لب‌ها گرد می‌شود، با آوا.", tip: "همین حرف ضمه را دراز می‌کند." },
    ya: { articulation: "میان زبان به سوی سقف بالا می‌رود، با آوا.", tip: "همین حرف کسره را دراز می‌کند." },
  },
};


/**
 * Qaida course prose in Dari, keyed by the curriculum's own ids. Text only:
 * order, prerequisites, Arabic examples, Quran references and answer
 * correctness stay in the curriculum. Every level is translated; a lesson added
 * to the curriculum appears here in English until its four strings are written,
 * and the coverage test reports it.
 */
export const qaida: QaidaTextPack = {
  lessons: {
    "letters-alif-ba-ta-tha": {
      title: "الف، با، تا، ثا",
      objective: "الف، با، تا و ثا را از روی شکل و نام بشناسید.",
      teaching: "چهار حرف نخست. با، تا و ثا یک شکل دارند و تنها با نقطه‌ها فرق می‌کنند: یکی زیر، دو تا بالا، سه تا بالا. الف یک خط ایستادهٔ تنهاست.",
    },
    "letters-jeem-hha-kha": {
      title: "جیم، حا، خا",
      objective: "جیم، حا و خا را از روی شکل و نام بشناسید.",
      teaching: "سه حرف بر یک شکل. جیم درونش نقطه دارد، حا نقطه ندارد، و خا بالایش نقطه دارد.",
    },
    "letters-dal-dhal": {
      title: "دال و ذال",
      objective: "دال و ذال را از روی شکل و نام بشناسید.",
      teaching: "یک شکل و یک نقطه فرق. دال ساده است؛ ذال بالایش نقطه دارد. هیچ‌کدام به حرف پس از خود نمی‌پیوندد.",
    },
    "letters-ra-zay": {
      title: "را و زی",
      objective: "را و زی را از روی شکل و نام بشناسید.",
      teaching: "شکلی که زیر خط می‌رود. را ساده است، زی بالایش نقطه دارد. مانند دال، این‌ها هم به پس از خود نمی‌پیوندند.",
    },
    "letters-seen-sheen": {
      title: "سین و شین",
      objective: "سین و شین را از روی شکل و نام بشناسید.",
      teaching: "سه دندانه و پس از آن یک کاسه. سین ساده است؛ شین بالایش سه نقطه دارد.",
    },
    "letters-sad-dad": {
      title: "صاد و ضاد",
      objective: "صاد و ضاد را از روی شکل و نام بشناسید.",
      teaching: "یک حلقه و یک کاسه. صاد ساده است؛ ضاد بالایش نقطه دارد. این‌ها جفت‌های سنگین سین و دال‌اند.",
    },
    "letters-tta-zza": {
      title: "طا و ظا",
      objective: "طا و ظا را از روی شکل و نام بشناسید.",
      teaching: "یک حلقه با خط ایستاده. طا ساده است؛ ظا بالایش نقطه دارد. هر دو سنگین‌اند و جدا از تای سبکِ درس نخست نوشته می‌شوند.",
    },
    "letters-ayn-ghayn": {
      title: "عین و غین",
      objective: "عین و غین را از روی شکل و نام بشناسید.",
      teaching: "باز هم یک شکل. عین ساده است؛ غین بالایش نقطه دارد.",
    },
    "letters-fa-qaf": {
      title: "فا و قاف",
      objective: "فا و قاف را از روی شکل و نام بشناسید.",
      teaching: "فا بالایش یک نقطه دارد، قاف دو نقطه. کاسهٔ آن‌ها هم فرق دارد: کاسهٔ قاف زیر خط می‌رود.",
    },
    "letters-kaf-to-ya": {
      title: "از کاف تا یا",
      objective: "کاف، لام، میم، نون، ها، واو و یا را از روی شکل و نام بشناسید.",
      teaching: "هفت حرف پایانی الفبا، هر کدام شکل ویژهٔ خود را دارد.",
    },
    "letters-similar": {
      title: "حرف‌هایی که با نقطه شناخته می‌شوند",
      objective: "حرف‌هایی را که یک تن دارند و تنها با نقطه فرق می‌کنند از هم جدا کنید.",
      teaching: "بیشتر حرف‌های عربی تن خود را با یک یا دو حرف دیگر شریک‌اند. همهٔ فرق در نقطه‌هاست: نخست تن را بخوانید، سپس نقطه‌ها را بشمارید و ببینید بالای خط‌اند یا زیر آن.",
    },
    "letters-similar-shapes": {
      title: "حرف‌های دیگری که آسان اشتباه می‌شوند",
      objective: "جفت‌های سنگین و سبک، و حرف‌هایی را که نوآموز بیشتر به‌جای هم می‌خواند، از هم جدا کنید.",
      teaching: "این جفت‌ها با یک نقطه، یک حلقه یا یک خط فرق می‌کنند. دو تای آن‌ها — ه و ح، ک و ق — ارزش دارد پهلوی هم دیده شوند، چون نوآموز اغلب یکی را به‌جای دیگری می‌خواند. به شکل روی صفحه نگاه کنید؛ اما اینکه هر حرف چگونه گفته می‌شود، آن را از استاد و از قاری بشنوید.",
      boundary: "این جدا کردن شکل‌ها روی صفحه است. اما مخرج هر حرف — اینکه از کدام جای دهان بیرون می‌آید — باید از استاد شایسته شنیده شود؛ تمرین نوشتاری آن را نشان نمی‌دهد و برنامه دربارهٔ آن داوری نمی‌کند.",
    },
    "forms-four-positions": {
      title: "چهار جایگاه",
      objective: "یک حرف را تنها، در آغاز، در میان و در پایان کلمه بخوانید.",
      teaching: "شکل حرف بر پایهٔ جای آن در کلمه دگرگون می‌شود. با تنها ب است، در آغاز بـ، در میان ـبـ و در پایان ـب. تن حرف هر بار همان است — تنها خط‌های پیوند دگرگون می‌شود.",
    },
    "forms-non-connectors": {
      title: "حرف‌هایی که به پس از خود نمی‌پیوندند",
      objective: "شش حرفی را که هرگز به حرف پس از خود نمی‌پیوندند بشناسید.",
      teaching: "شش حرف — ا د ذ ر ز و — به حرف پیش از خود می‌پیوندند اما هرگز به حرف پس از خود نه. کلمه نزد هر یک از آن‌ها می‌شکند، و به همین سبب برخی کلمه‌ها دو کلمه به نظر می‌رسند.",
    },
    "forms-joining-practice": {
      title: "پیوند دادن حرف‌ها",
      objective: "ترکیب‌های کوتاه پیوسته را بخوانید و ببینید شکستگی‌ها کجا می‌افتند.",
      teaching: "ترکیب پیوسته را حرف به حرف از راست به چپ بخوانید. هرجا حرف نپیوندنده بیاید، حرف پس از آن شکل تازه‌ای را آغاز می‌کند.",
    },
    "harakat-fatha": {
      title: "فتحه (زبر)",
      objective: "حرفی را که فتحه دارد بخوانید.",
      teaching: "فتحه خط کوچکی بالای حرف است و به آن آوای کوتاه «اَ» می‌دهد: بَ «بَ» خوانده می‌شود و تَ «تَ».",
    },
    "harakat-kasra": {
      title: "کسره (زیر)",
      objective: "حرفی را که کسره دارد بخوانید.",
      teaching: "کسره همان خط کوچک است که زیر حرف نوشته می‌شود و آوای کوتاه «اِ» می‌دهد: بِ «بِ» خوانده می‌شود.",
    },
    "harakat-damma": {
      title: "ضمه (پیش)",
      objective: "حرفی را که ضمه دارد بخوانید.",
      teaching: "ضمه واو کوچکی است که بالای حرف نوشته می‌شود و آوای کوتاه «اُ» می‌دهد: بُ «بُ» خوانده می‌شود.",
    },
    "harakat-combinations": {
      title: "ترکیب دو حرف",
      objective: "دو حرف حرکت‌دار را با هم بخوانید، سپس کلمهٔ کوتاه قرآنی را که تنها حرکت‌های کوتاه دارد.",
      teaching: "هر حرف را با حرکت خودش بخوانید، سپس بی‌درنگ به هم بپیوندید: بَتَ «بَ-تَ» خوانده می‌شود. چون این جفت آسان شد، همین خواندن یک کلمهٔ راستین را می‌برد — «هُوَ» از سورهٔ اخلاص دو حرف است و دو حرکت کوتاه، و بس.",
    },
    "tanween-three-marks": {
      title: "سه تنوین",
      objective: "دو زبر، دو زیر و دو پیش را بشناسید.",
      teaching: "تنوین حرکت دوگانه در پایان کلمه است. دو زبر «ـاً» خوانده می‌شود، دو زیر «ـٍ» و دو پیش «ـٌ». دو زبر بیشتر بر الفی می‌نشیند که در پایان نوشته شده است.",
    },
    "tanween-reading": {
      title: "خواندن کلمه‌هایی که به تنوین پایان می‌یابند",
      objective: "کلمهٔ قرآنی‌ای را که به تنوین پایان می‌یابد بخوانید.",
      teaching: "کلمه‌ای که به تنوین پایان می‌یابد، هنگام ادامه دادن با حرکت دوگانه خوانده می‌شود. کلمه را تا پایانش بخوانید و پیش از نشانه نایستید.",
    },
    "madd-long-vowels": {
      title: "سه حرکت دراز (مد)",
      objective: "الف، واو و یای مد را وقتی پس از حرکت هم‌جنس خود می‌آیند بشناسید.",
      teaching: "حرکت کوتاه وقتی دراز می‌شود که حرف هم‌جنس خودش پس از آن بیاید: فتحه با الف (بَا)، ضمه با واو (بُوْ)، کسره با یا (بِيْ). دهان همان صدا را درازتر نگه می‌دارد.",
      boundary: "این درس دربارهٔ دیدن مد روی صفحه است. اینکه چقدر نگه داشته شود و چگونه ادا شود، کار استاد واجد شرایط و ضبط قاری است؛ پروگرام آن را اندازه نمی‌گیرد.",
    },
    "madd-short-vs-long": {
      title: "کوتاه در برابر دراز",
      objective: "حرکت کوتاه را از جفت دراز آن در یک نگاه فرق کنید.",
      teaching: "بَ و بَا همان حرف با همان حرکت است؛ الف است که آن را دراز می‌کند. یکسان خواندن این دو، عام‌ترین اشتباه شروع‌کننده‌هاست، و پیش از آنکه اشتباه صدا باشد، اشتباه خواندن است.",
      boundary: "پروگرام تنها می‌بیند که آیا این دو را روی صفحه از هم فرق کرده می‌توانید. اینکه دراز را به اندازهٔ درست نگه داشتید یا نه، کار استاد واجد شرایط است؛ پروگرام آن را اندازه نمی‌گیرد.",
    },
    "sukoon-basics": {
      title: "سکون",
      objective: "حرفی را که سکون دارد بخوانید.",
      teaching: "سکون یک دایرهٔ خرد بالای حرف است. معنایش این است که حرف حرکت خود را ندارد: صدایی را که پیش از آن آمده می‌بندد. بَبْ «بَب» خوانده می‌شود.",
    },
    "sukoon-quran-words": {
      title: "سکون در کلمات قرآنی",
      objective: "کلمات کوتاه قرآنی را که حرف ساکن دارند بخوانید.",
      teaching: "بیشتر کلمات قرآنی یک حرف حرکت‌دار را به یک حرف ساکن وصل می‌کنند. اول حرف حرکت‌دار را بخوانید، بعد آن را روی حرف ساکن ببندید، بدون آنکه حرکتی از خود اضافه کنید.",
    },
    "shaddah-basics": {
      title: "شده",
      objective: "حرف مشدد را بخوانید.",
      teaching: "شده نشانی خرد بالای حرف است، مانند یک «و» گِرد. آن حرف را دوچند می‌کند: اولی سکون دارد و دومی حرکت، پس حرف نگه داشته می‌شود، نه اینکه دو بار گفته شود. به همین سبب سکون پیشتر می‌آید — شده یک حرف ساکن است که به یک حرف حرکت‌دار وصل شده است.",
    },
    "shaddah-quran-words": {
      title: "شده در کلمات قرآنی",
      objective: "کلمات قرآنی را که شده دارند بخوانید.",
      teaching: "شده در سراسر قرآن هست و کلمه را تغییر می‌دهد: حرف مشدد را همچون یک صدای نگه‌داشته بخوانید، نه دو حرف جدا.",
    },
    "lam-sun-moon": {
      title: "حروف شمسی و حروف قمری",
      objective: "«ال» را پیش از هر دو نوع حرف درست بخوانید.",
      teaching: "پیش از حرف قمری، لام «ال» خوانده می‌شود و سکون دارد: اَلْحَمْدُ. پیش از حرف شمسی، لام خوانده نمی‌شود؛ به جایش حرف بعدی دوچند می‌شود و شده می‌گیرد: الصِّرَاطَ. مصحف خودش نشان می‌دهد: سکون بالای لام را ببینید، یا شده را بالای حرف پس از آن.",
    },
    "lam-reading-practice": {
      title: "خواندن «ال» در متن",
      objective: "کلمات دارای «ال» را بخوانید، بدون آنکه بایستید و فکر کنید چه نوع حرفی پس از آن آمده.",
      teaching: "با تمرین، شده و سکون کار را برای شما می‌کنند: همان را می‌خوانید که نوشته شده است. این‌ها را به نوبت بلند بخوانید و ببینید لام هر بار چگونه رفتار می‌کند.",
    },
    "hamzah-seats": {
      title: "همزه و کرسی‌های آن",
      objective: "همزه را به‌تنهایی، روی جای‌هایش، و به‌صورت الفِ حرکت‌دار در آغاز کلمه بخوانید.",
      teaching: "همزه صدایی جداگانه است. به‌تنهایی ء نوشته می‌شود، و درون کلمه اغلب روی یک جای می‌نشیند: ؤ روی واو، ئ روی یا. در آغاز کلمه، خط هندی-پاکستانی هیچ نشانهٔ همزه نمی‌نویسد: الفی که حرکت دارد — اَ اِ اُ — همان همزه است. جای فقط نوشتار است، نه صدا: همزه روی همهٔ آن‌ها یکسان خوانده می‌شود.",
    },
    "hamzah-wasl": {
      title: "همزهٔ وصل",
      objective: "الفی را بشناسید که با شروع از آن خوانده می‌شود و با ادامه از کلمهٔ پیشین از آن می‌گذرید.",
      teaching: "الفِ «ال» و الفِ کلمه‌هایی مانند اِهْدِنَا الفِ وصل است. اگر با آن آغاز کنید خوانده می‌شود: خط هندی-پاکستانی در این حالت حرکتی را که با آن آغاز می‌کنید روی الف چاپ می‌کند، مانند اَلْحَمْدُ و اِهْدِنَا. اگر از کلمهٔ پیشین به آن وصل شوید، از آن می‌گذرید و به حرف بعدی می‌روید: خط در این حالت الف را بی‌نشانه می‌گذارد، مانند الرَّحْمٰنِ در میان آیه. مصحف عثمانی در «تمرین» و «خواندن» به‌جای آن، نشانهٔ کوچکی بالای این الف می‌گذارد.",
    },
    "hamzah-orthography": {
      title: "سه شکل نوشتاری که باید بشناسید: ـٰي در پایان کلمه، ة و الف کوچک",
      objective: "سه شکل نوشتاری را بخوانید که شروع‌کننده در مصحف پیوسته می‌بیند.",
      teaching: "سه شکل که باید با دیدن شناخت. در پایان کلمه، یایی که پس از فتحهٔ ایستاده می‌آید (ـٰي) «آ»ی دراز خوانده می‌شود، نه «ی» — نامش الف مقصوره است، مانند عَلٰي. ة هایی است با دو نقطه که تای گرد نام دارد؛ وقتی به کلمهٔ بعد وصل می‌کنید «ت» خوانده می‌شود، و وقتی بر آن می‌ایستید «ه». الف کوچک الفی ریز است که بالای حرف چاپ می‌شود — همان فتحهٔ ایستاده که با حرکت‌های دراز دیدید: آنجا «آ»ی دراز بخوانید، هرچند الف کامل نوشته نشده است.",
    },
    "tajweed-qalqalah": {
      title: "حروف قلقله",
      objective: "پنج حرف قلقله را وقتی سکون دارند بشناسید.",
      teaching: "پنج حرف — ق ط ب ج د، که با «قطب جد» به یاد می‌مانند — وقتی سکون دارند یا روی آن‌ها می‌ایستید، انعکاس کوچکی می‌دهند. این درس تنها شناختن آن‌ها روی صفحه است.",
      boundary: "شناختن حرف قلقله یک مهارت خواندن است. اینکه قلقلهٔ شما درست ادا شد یا نه، کار استاد واجد شرایط است؛ پروگرام از روی متن نوشته‌شده دربارهٔ آن قضاوت نمی‌کند.",
    },
    "tajweed-noon-sakinah": {
      title: "نون ساکنه و تنوین",
      objective: "نون ساکن و تنوین را بشناسید و بدانید که حرف پس از آن‌ها تعیین می‌کند کدام یک از چهار حالت به کار می‌رود.",
      teaching: "نون ساکن و تنوین بر اساس حرفی که پس از آن‌ها می‌آید به یکی از چهار گونه خوانده می‌شوند: اظهار (آشکار گفتن)، ادغام (داخل شدن در حرف بعدی)، اقلاب (برگرداندن به سوی میم)، اخفا (پنهان میان این دو). در این سطح یاد می‌گیرید که نون و تنوین را روی صفحه ببینید و بدانید چهار امکان وجود دارد — اینکه کدام یک به کار می‌رود و هر یک چگونه گفته می‌شود، با استاد و با شنیدن قاری یاد گرفته می‌شود.",
      boundary: "این‌ها نام‌های همان چیزی‌اند که نوشته شده است. پروگرام ارزیابی نمی‌کند که اخفا، ادغام یا غنهٔ شما درست ادا شد یا نه — تنها یک استاد واجد شرایط، یا یک ارزیابی صوتی تخصصی، می‌تواند در این باره سخن بگوید.",
    },
    "tajweed-meem-ghunnah": {
      title: "میم ساکنه و غنه",
      objective: "میم ساکن را بشناسید، و آن نشانی را که می‌گوید نون یا میم با غنه نگه داشته می‌شود.",
      teaching: "میم ساکن سه حالت از خود دارد، و هر نون یا میمی که شده داشته باشد با غنه — یعنی صدای نرم بینی — خوانده می‌شود. روی صفحه، شده را بجویید.",
      boundary: "این شناختن روی صفحه است. اینکه غنه چقدر نگه داشته می‌شود و چگونه باید شنیده شود، از استاد واجد شرایط و از شنیدن قاری می‌آید؛ پروگرام آن را اندازه نمی‌گیرد.",
    },
    "symbols-stop-marks": {
      title: "نشانه‌های وقف",
      objective: "حروف خردی را بشناسید که بالای سطر چاپ می‌شوند و می‌گویند کجا ایستاده می‌توانید.",
      teaching: "مصحف جاهای وقف را با حروف خرد نشانی می‌کند: م وقف لازم، لا اینجا نایستید، ج وقف جایز است، قلي وقف بهتر است، صلي ادامه بهتر است. این‌ها کمکِ خواندن‌اند و برای آن گذاشته شده‌اند که معنا نشکند.",
      boundary: "این نشانه‌ها می‌گویند وقف کجا جایز یا بهتر است. اینکه برای معنا کجا بایستید و بعد از کجا شروع کنید، با راهنمایی استاد واجد شرایط است؛ پروگرام نمی‌بیند که کجا ایستادید.",
    },
    "symbols-small-marks": {
      title: "نشانه‌های خرد در متن",
      objective: "نشانه‌های خردی را بشناسید که در خود کلمات چاپ می‌شوند.",
      teaching: "جز نشانه‌های وقف، مصحف در خود سطر هم نشانه‌های خرد چاپ می‌کند: همان الف خرد که پیشتر دیدید، برای «ا»ی دراز جایی که الف نوشته نشده؛ نشان مد موج‌دار «ٓ» که می‌گوید این حرکت دراز بیشتر از معمول نگه داشته می‌شود؛ و شمارهٔ آیت در گل خودش در پایان هر آیت.",
      boundary: "شناختن یک نشانه، مهارت خواندن است. اینکه مد چقدر نگه داشته می‌شود با استاد واجد شرایط تعیین می‌شود؛ پروگرام آن را اندازه نمی‌گیرد.",
    },
    "quran-words": {
      title: "کلمات قرآنی",
      objective: "کلمات تنهای قرآنی را بخوانید که هر چه تا اینجا آموخته‌اید در آن‌ها به کار رفته است.",
      teaching: "تقریباً هر چه دیده‌اید در همین چهار کلمه می‌آید: حرف ساکن، حرکت دراز، شده، حرف شمسی و حرف قمری، و الف خرد. هر کدام را آهسته بخوانید، بعد یک بار دیگر با سرعت یکنواخت.",
    },
    "quran-phrases": {
      title: "دو کلمه با هم",
      objective: "دو کلمهٔ قرآنی را در یک ترکیب بخوانید، بدون توقف در میان آن‌ها.",
      teaching: "کلمات تنها بخش دشوارند؛ وصل کردن آن‌ها گام بعدی است. هر جفت را یکسره بخوانید، بدون مکث در وسط، بعد بشنوید که قاری همان ترکیب را چگونه می‌خواند و همراهش بروید.",
    },
    "quran-first-ayah": {
      title: "نخستین آیت شما",
      objective: "یک آیت کامل را از مصحف بخوانید.",
      teaching: "کلماتی که همین حالا خواندید یک آیت می‌سازند. آن را در بخش تمرین باز کنید: متن از معلومات قرآنی خود پروگرام می‌آید، و اول یک قاری واجد شرایط برای شنیدن هست.",
    },
    "quran-short-ayat": {
      title: "آیت‌های کوتاه",
      objective: "چند آیت کوتاه را پشت سر هم بخوانید.",
      teaching: "این‌ها را یکی پس از دیگری بخوانید، اول کوتاه‌ترین. هر کدام آن‌قدر کوتاه است که در یک نفس بگنجد، و هر کدام تنها همان حروف، حرکت‌ها و نشانه‌هایی را دارد که اکنون می‌شناسید.",
    },
    "quran-short-surah": {
      title: "یک سورهٔ کامل، ضبط‌شده",
      objective: "یک سورهٔ کوتاه کامل را تمام کنید و هر آیت را برای بررسی کلمات ضبط کنید.",
      teaching: "گام آخر قاعده، نخستین گام تمرین تلاوت شماست. در درس پیش آیت اول سورهٔ اخلاص را خواندید؛ این سه آیت آن را کامل می‌کنند. هر کدام را در بخش تمرین باز کنید، قاری را بشنوید، بعد صدای خود را ضبط کنید. بررسی به شما می‌گوید کدام کلمات شناخته شدند و از کجا دوباره شروع کنید — این یک بررسی خواندن است، نه قضاوت دربارهٔ زیبایی تلاوت.",
      boundary: "بررسی ضبط‌شده تنها کلمات نوشته‌شده را با آیت مقایسه می‌کند. تجوید، مخرج، درازی مد یا غنه را ارزیابی نمی‌کند.",
    },
    // Lessons added with the Noorani-style expansion (AI-drafted; pending teacher review).
    "letters-heavy": {
      title: "هفت حرف سنگین",
      objective: "هفت حرف سنگین را روی صفحه از حرف‌های سبک جدا کنید.",
      teaching: "هفت حرف همیشه سنگین و با دهان پُر خوانده می‌شوند: خ ص ض غ ط ق ظ، که در عبارت «خُصَّ ضَغْطٍ قِظْ» جمع شده‌اند. بقیهٔ حرف‌ها سبک‌اند. بسیاری از آن‌ها یک جفت سبک دارند که پیش‌تر شناخته‌اید: ص و س، ط و ت، ق و ک. این درس شناختن حرف‌های سنگین روی صفحه است.",
      boundary: "این شناختن حرف‌های سنگین روی صفحه است. اینکه حرف سنگین چگونه پُر ادا می‌شود، از استاد واجد شرایط و قاری شنیده می‌شود؛ پروگرام دربارهٔ آن داوری نمی‌کند.",
    },
    "letters-hamzah-lam-alif": {
      title: "همزه و لام‌الف",
      objective: "همزه را به‌عنوان یک حرف جداگانه، و لام‌الف را به‌عنوان لامِ پیوسته به الف بشناسید.",
      teaching: "قاعدهٔ نورانی بیست‌ونه حرف می‌شمارد: بیست‌وهشت حرفی که شناخته‌اید، و همزه ء، که حرفی جداگانه است و اغلب نشسته بر حرفی دیگر نوشته می‌شود (این جای‌ها را بعداً می‌آموزید). لا حرف تازه‌ای نیست. لامی است که به الف پیوسته و به یک شکل ویژه نوشته می‌شود، و آن را در قرآن بسیار خواهید دید.",
    },
    "forms-compound-letters": {
      title: "حروف مرکب",
      objective: "حرف‌های پیوسته به هم را در جفت‌های بسیار، از جمله لام‌الف، بخوانید.",
      teaching: "این صفحهٔ حروف مرکب قاعده است. هر جفت یا گروه اینجا پیوسته نوشته شده، همان‌گونه که حرف‌ها درون کلمه می‌آیند. پیدا کنید که یک حرف کجا تمام می‌شود و بعدی کجا آغاز می‌شود، و هر حرف را از راست به چپ نام ببرید. لام‌الف لا جفتی است که بیش از همه با آن روبه‌رو می‌شوید.",
    },
    "forms-muqattaat": {
      title: "حروف مقطعه",
      objective: "حروف مقطعهٔ آغاز سوره را با گفتن نام هر حرف بخوانید.",
      teaching: "بیست‌ونه سوره با حرف‌هایی آغاز می‌شوند که کلمه نیستند: الٓمّٓ با نام حرف‌ها خوانده می‌شود — الف، لام، میم. شما اکنون هر حرف و نامش را می‌شناسید، پس می‌توانید آن‌ها را بخوانید. برخی از این نام‌ها در تلاوت دراز کشیده می‌شوند؛ نشانهٔ موج‌دار بالای آن‌ها این را نشان می‌دهد.",
      boundary: "این خواندن نام حرف‌ها از روی صفحه است. اینکه هر نام در تلاوت چقدر کشیده شود، کار استاد واجد شرایط و قاری است؛ پروگرام آن را اندازه نمی‌گیرد.",
    },
    "harakat-exercises": {
      title: "صفحهٔ تمرین: حرکت‌های کوتاه آمیخته",
      objective: "ترکیب‌های سه‌حرفی را بخوانید که هر حرفش حرکت کوتاه خود را دارد.",
      teaching: "این صفحهٔ تمرین حرکت‌های کوتاه در قاعده است. اکنون هر حرف فتحه، کسره یا ضمه دارد و آمیخته‌اند. هر حرف را با حرکت خودش بخوانید، سپس بی‌درنگ به هم بپیوندید. آهسته بخوانید: هدف خواندن هر نشانه است، نه حدس زدن کلمه.",
    },
    "tanween-exercises": {
      title: "صفحهٔ تمرین: تنوین",
      objective: "ترکیب‌های دوحرفی را بخوانید که به تنوین ختم می‌شوند.",
      teaching: "صفحهٔ تمرین تنوین. حرف اول حرکت کوتاه دارد و حرف آخر تنوین. اول را بخوانید، سپس با حرکت دوگانه تمام کنید: بَتٌ «بَ-تُن» خوانده می‌شود.",
    },
    "madd-standing-harakat": {
      title: "حرکت‌های ایستاده",
      objective: "حرکت درازی را بشناسید که به‌جای یک حرف کامل، به‌صورت نشانهٔ کوچک ایستاده نوشته می‌شود.",
      teaching: "گاهی حرکت دراز به‌جای الف، یا یا واو کامل، به‌صورت نشانه‌ای کوچک نوشته می‌شود. فتحهٔ ایستاده ـٰ الف کوچک ایستاده بالای حرف است و «آ» دراز خوانده می‌شود. کسرهٔ ایستاده ـٖ زیر حرف «ای» دراز خوانده می‌شود، و ضمهٔ وارونه ـٗ بالای آن «او» دراز. این دوره به شیوهٔ جنوب آسیا چاپ شده و هر سه را دارد. مصحف عثمانی در «تمرین» و «خواندن» نیز فتحهٔ ایستاده را همین‌گونه چاپ می‌کند، اما دو تای دیگر را به‌صورت یای کوچک و واو کوچک می‌نویسد.",
      boundary: "این شناختن حرکت دراز روی صفحه است. اینکه چقدر نگه داشته شود، کار استاد واجد شرایط و ضبط قاری است؛ پروگرام آن را اندازه نمی‌گیرد.",
    },
    "madd-exercises": {
      title: "صفحهٔ تمرین: حرکت‌های دراز",
      objective: "ترکیب‌های دو هجای دراز را بخوانید و هر کدام را نگه دارید.",
      teaching: "صفحهٔ تمرین حرکت‌های دراز. هر هجا حرف مد خود را دارد: حرکت را بخوانید و آن را در حرفی که درازش می‌کند نگه دارید، سپس به بعدی بروید. بَاتُوْ «بَا-تُوْ» خوانده می‌شود.",
      boundary: "پروگرام بررسی می‌کند که بخوانید کدام حرکت‌ها دراز است. اینکه هر کدام را چقدر نگه دارید، کار استاد واجد شرایط است؛ پروگرام آن را اندازه نمی‌گیرد.",
    },
    "sukoon-leen": {
      title: "حروف لین",
      objective: "واو یا یای ساکن پس از فتحه را بخوانید و آن را از حرکت دراز جدا کنید.",
      teaching: "وقتی واو یا یا ساکن باشد و حرف پیش از آن فتحه داشته باشد، حرف لین است: بَوْ «بَو» خوانده می‌شود، بَيْ «بَی» — صدایی لغزنده، نه حرکت دراز. آن را با بُوْ مقایسه کنید، که آنجا واو پس از ضمه می‌آید و حرکت را دراز می‌کند.",
    },
    "shaddah-combinations": {
      title: "تشدید با سکون، و غنه",
      objective: "حرف مشدد را که پس از آن حرف ساکن می‌آید، و نون و میم مشدد را بخوانید.",
      teaching: "دو الگوی آخر پیش از کلمه‌های قرآنی. پس از حرف مشدد ممکن است حرف ساکن بیاید: اَبَّتْ «اَبَّت» خوانده می‌شود. و نون یا میم مشدد — اَنَّ، اَمَّ — با غنه خوانده می‌شود، که صدایی از بینی است، و در درس‌های تجوید دوباره با آن روبه‌رو می‌شوید.",
      boundary: "این خواندن نشانه‌ها روی صفحه است. اینکه غنه چقدر نگه داشته شود و چگونه شنیده شود، از استاد واجد شرایط می‌آید؛ پروگرام آن را اندازه نمی‌گیرد.",
    },
    "symbols-stopping": {
      title: "ایستادن بر کلمه (وقف)",
      objective: "بخوانید که وقتی بر کلمه‌ای می‌ایستید، پایان آن چگونه تغییر می‌کند.",
      teaching: "وقتی بر کلمه‌ای می‌ایستید، پایانش تغییر می‌کند. فتحه، کسره یا ضمهٔ آخر سکون می‌شود: الْفَلَقِ «الفَلَق» خوانده می‌شود. کسرتین و ضمتین هم سکون می‌شوند: اَحَدٌ «اَحَد» خوانده می‌شود. فتحتین «آ»ی دراز می‌شود: بَتًا «بَتَا» خوانده می‌شود. تای گرد ة های ساکن می‌شود: هُمَزَةٍ «هُمَزَه» خوانده می‌شود. حرکت دراز پیش از پایان، دراز می‌ماند.",
      boundary: "این‌ها قاعده‌های خواندن پایان کلمه هنگام وقف است. اینکه کجا بایستید، و ریزه‌کاری‌های وقف، با استاد واجد شرایط آموخته می‌شود؛ پروگرام بررسی نمی‌کند کجا یا چگونه ایستادید.",
    },
    // Added with the Indo-Pak script (AI-drafted; pending teacher review).
    "quran-two-scripts": {
      title: "دو خط، یک قرآن",
      objective: "همان کلمه‌های قرآنی را در خط هندی-پاکستانی این دوره و در خط عثمانی «تمرین» و «خواندن» بشناسید.",
      teaching: "این دوره به خط هندی-پاکستانی چاپ شده است، همان‌گونه که قاعدهٔ نورانی و مصحف‌های جنوب آسیا چاپ می‌شوند. بخش‌های «تمرین» و «خواندن» خط عثمانی مصحف مدینه را نشان می‌دهند. کلمه‌ها و خواندنشان یکی است؛ تنها برخی نشانه‌ها جور دیگری نوشته می‌شوند. خط هندی-پاکستانی بر واو و یای دراز سکون می‌گذارد، فتحهٔ ایستاده را بی فتحهٔ کنارش می‌نویسد، و همزهٔ آغاز کلمه و الف وصل را الفی ساده می‌نویسد. هر جفت را مقایسه کنید، سپس آیه را در «تمرین» باز کنید و همان کلمه‌ها را پیدا کنید.",
    },
  },
  exercises: promptsFromPhrasebook(QAIDA_LESSONS, {
    "Which of these is Thaa?":
      "کدام یک از این‌ها ثاست؟",
    "Which of these is Haa?":
      "کدام یک از این‌ها حاست؟",
    "Which of these is Dhaal?":
      "کدام یک از این‌ها ذال است؟",
    "Which of these is Zaay?":
      "کدام یک از این‌ها زای است؟",
    "Which of these is Seen?":
      "کدام یک از این‌ها سین است؟",
    "Which of these is Daad?":
      "کدام یک از این‌ها ضاد است؟",
    "Which of these is Zaa?":
      "کدام یک از این‌ها ظاست؟",
    "Which of these is Ayn?":
      "کدام یک از این‌ها عین است؟",
    "Which of these is Qaaf?":
      "کدام یک از این‌ها قاف است؟",
    "Which of these is Haa (soft)?":
      "کدام یک از این‌ها های نرم است؟",
    "Which of these is Kaaf?":
      "کدام یک از این‌ها کاف است؟",
    "Which shows a fatha followed by alif?":
      "کدام یک فتحه‌ای را نشان می‌دهد که الف پس از آن آمده؟",
    "Which shows a damma followed by waw?":
      "کدام یک ضمه‌ای را نشان می‌دهد که واو پس از آن آمده؟",
    "Which of these is the long one?":
      "کدام یک از این‌ها دراز است؟",
    "Read this word from the Quran aloud, holding the long vowel.":
      "این کلمهٔ قرآنی را بلند بخوانید و حرکت دراز را نگه دارید.",
    "What does this small circle above the letter mean?":
      "این دایرهٔ خرد بالای حرف چه معنا دارد؟",
    "How does this read?":
      "این چگونه خوانده می‌شود؟",
    "Read this word from the Quran aloud, closing the Laam without a vowel.":
      "این کلمهٔ قرآنی را بلند بخوانید و لام را بدون حرکت ببندید.",
    "Read this one aloud — two sakin letters in the same word.":
      "این یکی را بلند بخوانید — دو حرف ساکن در یک کلمه.",
    "In this word, which letter carries the sukoon?":
      "در این کلمه، کدام حرف سکون دارد؟",
    "What does the shaddah tell you to do?":
      "شده به شما می‌گوید چه کنید؟",
    "Which shows a shaddah carrying kasra?":
      "کدام یک شده‌ای را نشان می‌دهد که کسره دارد؟",
    "Which of these words carries a shaddah?":
      "کدام یک از این کلمات شده دارد؟",
    "In اَلْحَمْدُ, is the Laam of ال read?":
      "در اَلْحَمْدُ، آیا لام «ال» خوانده می‌شود؟",
    "In الصِّرَاطَ, why is there a shaddah on the Saad?":
      "در الصِّرَاطَ، چرا بالای صاد شده هست؟",
    "Read this aloud — a sun letter, so the Laam merges into it.":
      "این را بلند بخوانید — حرف شمسی است، پس لام در آن داخل می‌شود.",
    "Read this aloud — a moon letter, so the Laam is read with its sukoon.":
      "این را بلند بخوانید — حرف قمری است، پس لام با سکون خود خوانده می‌شود.",
    "In ئ, what is the hamzah sitting on?":
      "در ئ، همزه بالای چه نشسته است؟",
    "You are continuing from the previous word into ال. What happens to its alif?":
      "از کلمهٔ پیشین به «ال» ادامه می‌دهید. بر سر الف آن چه می‌آید؟",
    "Start on this word and read it aloud, sounding the opening alif.":
      "از همین کلمه شروع کنید و بلند بخوانیدش، الف آغازین را ادا کنید.",
    "What does a small alif printed above a letter tell you?":
      "الف خردی که بالای یک حرف چاپ شده به شما چه می‌گوید؟",
    "You stop at the end of a word ending in ة. How is it read?":
      "روی کلمه‌ای می‌ایستید که به «ة» تمام می‌شود. چگونه خوانده می‌شود؟",
    "Which of these is a qalqalah letter?":
      "کدام یک از این‌ها حرف قلقله است؟",
    "Which of these words ends in a qalqalah letter, so it echoes when you stop on it?":
      "کدام یک از این کلمات به حرف قلقله تمام می‌شود، طوری که با ایستادن روی آن انعکاس می‌دهد؟",
    "Which of these carries a Noon with sukoon?":
      "کدام یک از این‌ها نون ساکن دارد؟",
    "Tanween follows the same four cases as a sakin Noon. Which of these carries tanween?":
      "تنوین هم مانند نون ساکن همان چهار حالت را دارد. کدام یک از این‌ها تنوین دارد؟",
    "Which of these is read with ghunnah?":
      "کدام یک از این‌ها با غنه خوانده می‌شود؟",
    "Which mark on a Noon or a Meem tells you the reader holds a ghunnah there?":
      "کدام نشانی بالای نون یا میم می‌گوید که خواننده آنجا غنه را نگه می‌دارد؟",
    "What does لا above the line mean?":
      "«لا» بالای سطر چه معنا دارد؟",
    "What does م above the line mean?":
      "«م» بالای سطر چه معنا دارد؟",
    "What does قلي tell the reader?":
      "«قلي» به خواننده چه می‌گوید؟",
    "What is the decorated circle at the end of an ayah?":
      "دایرهٔ آراسته در پایان آیت چیست؟",
    "What does the wavy madd sign above a letter tell the reader?":
      "نشان موج‌دار مد بالای یک حرف به خواننده چه می‌گوید؟",
    "Read this word aloud.":
      "این کلمه را بلند بخوانید.",
    "Read this word aloud — a sun letter and a long vowel.":
      "این کلمه را بلند بخوانید — یک حرف شمسی و یک حرکت دراز.",
    "Read these two words as one phrase.":
      "این دو کلمه را همچون یک ترکیب بخوانید.",
    "Read this phrase — a sun letter, then a held Laam.":
      "این ترکیب را بخوانید — یک حرف شمسی، بعد لامی که نگه داشته می‌شود.",
    "Listen to the reciter, then read this ayah aloud.":
      "قاری را بشنوید، بعد این آیت را بلند بخوانید.",
    "Start with the shortest — one word. Listen, then read it aloud.":
      "از کوتاه‌ترین شروع کنید — یک کلمه. بشنوید، بعد بلند بخوانیدش.",
    "Now four words, all of them familiar by this point.":
      "حالا چهار کلمه، که تا این جا همه برای شما آشنا شده‌اند.",
    "And the ayah your phrases came from.":
      "و همان آیتی که ترکیب‌های شما از آن آمده بودند.",
    "You have read the first ayah of al-Ikhlas. Carry on: listen, then record the second.":
      "آیت اول سورهٔ اخلاص را خواندید. ادامه دهید: بشنوید، بعد آیت دوم را ضبط کنید.",
    "The third ayah.":
      "آیت سوم.",
    "And the fourth, which completes the surah.":
      "و چهارم، که سوره را کامل می‌کند.",
    "Which letter is this?": "این کدام حرف است؟",
    "Play the recording, then choose the letter you heard.": "ضبط را پخش کنید، سپس حرفی را که شنیدید برگزینید.",
    "Which two letters make this combination?": "این ترکیب از کدام دو حرف ساخته شده است؟",
    "How does this combination read?": "این ترکیب چگونه خوانده می‌شود؟",
    "Read this Quranic word aloud, then continue.": "این کلمهٔ قرآنی را بلند بخوانید، سپس ادامه دهید.",
    "Read this teaching combination aloud, then continue.": "این ترکیب آموزشی را بلند بخوانید، سپس ادامه دهید.",
    "Read this aloud, then continue.": "این را بلند بخوانید، سپس ادامه دهید.",
    "Which is Baa at the beginning of a word?": "کدام یک با در آغاز کلمه است؟",
    "Which is Noon in the middle of a word?": "کدام یک نون در میان کلمه است؟",
    "Which is Meem at the end of a word?": "کدام یک میم در پایان کلمه است؟",
    "Which of these does not join to the letter after it?": "کدام یک از این‌ها به حرف پس از خود نمی‌پیوندد؟",
    "Which of these does join forward?": "کدام یک از این‌ها به پس از خود می‌پیوندد؟",
    "Which one reads 'ba'?": "کدام یک «بَ» خوانده می‌شود؟",
    "Which one reads 'bi'?": "کدام یک «بِ» خوانده می‌شود؟",
    "Which one reads 'bu'?": "کدام یک «بُ» خوانده می‌شود؟",
    "Which one reads 'nu'?": "کدام یک «نُ» خوانده می‌شود؟",
    "Which one reads 'bun'?": "کدام یک «بٌ» خوانده می‌شود؟",
    "What is the mark above this letter called?": "نام نشانهٔ بالای این حرف چیست؟",
    "Where is a kasra written?": "کسره کجا نوشته می‌شود؟",
    "What is this ending called?": "نام این پایانه چیست؟",
    "Which ending does this word carry?": "این کلمه کدام پایانه را دارد؟",
    // Generated Noorani drills and the lessons added with them.
    "Read this row aloud, letter by letter.":
      "این سطر را با صدای بلند، حرف به حرف بخوانید.",
    "Say the name of each letter in this group, right to left.":
      "نام هر حرف این گروه را از راست به چپ بگویید.",
    "Which of these is Hamzah?":
      "کدام یک از این‌ها همزه است؟",
    "Which of these is Laam-Alif?":
      "کدام یک از این‌ها لام‌الف است؟",
    "Which of these is a heavy letter?":
      "کدام یک از این‌ها حرف سنگین است؟",
    "These letters are read by their names. Which names do you say?":
      "این حرف‌ها با نام‌هایشان خوانده می‌شوند. کدام نام‌ها را می‌گویید؟",
    "You stop on this word. How is its ending read?":
      "بر این کلمه می‌ایستید. پایانش چگونه خوانده می‌شود؟",
    // Indo-Pak script: new and reworded prompts.
    "How is a final ي after a standing fatha read?":
      "یای پایان کلمه پس از فتحهٔ ایستاده چگونه خوانده می‌شود؟",
    "Which of these is written in the Indo-Pak script of this course?":
      "کدام یک از این‌ها به خط هندی-پاکستانی این دوره نوشته شده است؟",
    "Open this ayah in Study and find the words you just compared.":
      "این آیه را در «تمرین» باز کنید و کلمه‌هایی را که همین حالا مقایسه کردید پیدا کنید.",
  }, {
    "Listen to the reciter's recording for how the echo sounds. This exercise only asks you to spot the letter.":
      "اینکه انعکاس چگونه شنیده می‌شود، از ضبط قاری بشنوید. این تمرین تنها از شما می‌خواهد حرف را پیدا کنید.",
    "Which of the four cases applies, and how each one sounds, is learned with a teacher and by listening to the reciter.":
      "اینکه کدام یک از چهار حالت به کار می‌رود و هر یک چگونه شنیده می‌شود، با استاد و با شنیدن قاری یاد گرفته می‌شود.",
    "How much longer is settled by the way you were taught to recite, with a qualified teacher. The sign only tells you that it is longer.":
      "اینکه چقدر درازتر نگه داشته شود، با شیوهٔ تلاوتی که آموخته‌اید و با استاد واجد شرایط تعیین می‌شود. نشانه تنها می‌گوید که درازتر است.",
    "The recording is a qualified reciter's, played as a reference. The app is not listening to you here.":
      "ضبط از یک قاری شایسته است و تنها برای راهنمایی پخش می‌شود. برنامه اینجا به شما گوش نمی‌دهد.",
  }),
};

export default { manifest, strings, lessons, qaida };
