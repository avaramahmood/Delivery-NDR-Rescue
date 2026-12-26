// Every customer-facing sentence the bot can say, in English, Hinglish (Roman), Hindi (Devanagari) and Tamil script.
// Fixed templates (rather than LLM-written replies) keep the replies cheap and fast, and make it impossible for the
// bot to invent a refund, a discount or a date that wasn't validated.
// Silent failure: a template that is missing in one language. render() falls back to English, and a test
// (templates.test.ts) asserts every key exists in every language.
import type { Lang } from './lang.ts';
import type { Slot } from './nlu.ts';
import { dayOfWeek } from './dates.ts';

type Table = Record<Lang, string>;

const FOOTER: Table = {
  en: 'Reply STOP to stop messages.',
  hinglish: 'Messages band karne ke liye STOP likhein.',
  hi: 'संदेश बंद करने के लिए STOP लिखें।',
  ta: 'செய்திகளை நிறுத்த STOP என்று அனுப்புங்கள்.',
};

const INTRO: Table = {
  en: 'Hi {name}, this is Dellivery about your {brand} order ({item}).',
  hinglish: 'Namaste {name}, Dellivery se message hai aapke {brand} order ({item}) ke baare mein.',
  hi: 'नमस्ते {name}, Dellivery की ओर से आपके {brand} ऑर्डर ({item}) के बारे में संदेश।',
  ta: 'வணக்கம் {name}, உங்கள் {brand} ஆர்டர் ({item}) பற்றி Dellivery-யிலிருந்து செய்தி.',
};

export const T = {
  opening_CUSTOMER_NOT_REACHABLE: {
    en: "Our courier couldn't reach you today. When should we deliver again? Reply with a day (today, tomorrow or day after) and a time: morning, afternoon or evening.",
    hinglish: 'Aaj courier aap tak nahi pahunch paya. Dobara kab deliver karein? Din batayein (aaj, kal ya parso) aur time: subah, dopahar ya shaam.',
    hi: 'आज कूरियर आप तक नहीं पहुँच पाया। हम दोबारा कब डिलीवर करें? दिन बताइए (आज, कल या परसों) और समय: सुबह, दोपहर या शाम।',
    ta: 'இன்று கூரியர் உங்களைத் தொடர்பு கொள்ள முடியவில்லை. மீண்டும் எப்போது டெலிவரி செய்யலாம்? நாள் (இன்று, நாளை அல்லது நாளை மறுநாள்) மற்றும் நேரம் (காலை, மதியம் அல்லது மாலை) சொல்லுங்கள்.',
  },
  opening_FUTURE_DELIVERY_REQUESTED: {
    en: 'You asked us to come later. Which day and time suit you? We can deliver up to 3 days from today (not on Sundays), in the morning, afternoon or evening.',
    hinglish: 'Aapne baad mein aane ko kaha tha. Kaunsa din aur time theek rahega? Hum aaj se 3 din tak deliver kar sakte hain (Sunday nahi), subah, dopahar ya shaam.',
    hi: 'आपने बाद में आने के लिए कहा था। कौन सा दिन और समय ठीक रहेगा? हम आज से 3 दिन तक (रविवार को छोड़कर) सुबह, दोपहर या शाम डिलीवर कर सकते हैं।',
    ta: 'நீங்கள் பின்னர் வரச் சொன்னீர்கள். எந்த நாள், எந்த நேரம் வசதி? இன்றிலிருந்து 3 நாட்களுக்குள் (ஞாயிறு தவிர) காலை, மதியம் அல்லது மாலை டெலிவரி செய்யலாம்.',
  },
  opening_ADDRESS_ISSUE: {
    en: "Our courier couldn't find your address. Please send your full address with house/flat number, a nearby landmark and the 6-digit pincode.",
    hinglish: 'Courier ko aapka address nahi mila. Kripya poora address bhejein: ghar/flat number, paas ka landmark aur 6-digit pincode.',
    hi: 'कूरियर को आपका पता नहीं मिला। कृपया पूरा पता भेजिए: मकान/फ्लैट नंबर, पास का कोई लैंडमार्क और 6 अंकों का पिनकोड।',
    ta: 'கூரியரால் உங்கள் முகவரியைக் கண்டுபிடிக்க முடியவில்லை. வீடு/பிளாட் எண், அருகிலுள்ள அடையாளம் (landmark) மற்றும் 6 இலக்க பின்கோடுடன் முழு முகவரியை அனுப்புங்கள்.',
  },
  opening_COD_NOT_READY: {
    en: "This is a ₹{amount} cash-on-delivery order and the payment couldn't be collected today. You can pay online instead: reply ONLINE and we'll send a secure payment link. Or tell us a day and time to come again with cash ready.",
    hinglish: 'Ye ₹{amount} ka cash-on-delivery order hai aur aaj payment nahi ho payi. Aap online bhi pay kar sakte hain: ONLINE likhein, hum secure payment link bhej denge. Ya batayein kis din aur time cash ke saath dobara aayein.',
    hi: 'यह ₹{amount} का कैश-ऑन-डिलीवरी ऑर्डर है और आज भुगतान नहीं हो पाया। आप ऑनलाइन भुगतान कर सकते हैं: ONLINE लिखिए, हम सुरक्षित पेमेंट लिंक भेज देंगे। या बताइए किस दिन और समय नकद के साथ दोबारा आएँ।',
    ta: 'இது ₹{amount} கேஷ்-ஆன்-டெலிவரி ஆர்டர், இன்று பணம் வசூலிக்க முடியவில்லை. ஆன்லைனில் செலுத்தலாம்: ONLINE என்று பதிலளியுங்கள், பாதுகாப்பான பேமென்ட் லிங்க் அனுப்புகிறோம். அல்லது பணத்துடன் மீண்டும் வர நாள், நேரம் சொல்லுங்கள்.',
  },
  opening_CUSTOMER_REFUSED: {
    en: "The order was refused at the door. Do you still want it? Tell us a day and time to deliver again, or reply RETURN if you don't want it.",
    hinglish: 'Order door par lene se mana kiya gaya. Kya aapko abhi bhi chahiye? Dobara delivery ka din aur time batayein, ya agar nahi chahiye toh RETURN likhein.',
    hi: 'ऑर्डर दरवाज़े पर लेने से मना किया गया। क्या आपको यह अभी भी चाहिए? दोबारा डिलीवरी का दिन और समय बताइए, या अगर नहीं चाहिए तो RETURN लिखिए।',
    ta: 'ஆர்டர் வாசலில் மறுக்கப்பட்டது. இன்னும் வேண்டுமா? மீண்டும் டெலிவரி செய்ய நாள், நேரம் சொல்லுங்கள்; வேண்டாம் என்றால் RETURN என்று பதிலளியுங்கள்.',
  },
  ask_slot: {
    en: 'Sure, {date}. What time suits you: morning, afternoon or evening?',
    hinglish: 'Theek hai, {date}. Kaunsa time: subah, dopahar ya shaam?',
    hi: 'ठीक है, {date}। कौन सा समय: सुबह, दोपहर या शाम?',
    ta: 'சரி, {date}. எந்த நேரம்: காலை, மதியம் அல்லது மாலை?',
  },
  ask_day: {
    en: 'Sure, {slot}. Which day works: {options}?',
    hinglish: 'Theek hai, {slot}. Kaunsa din: {options}?',
    hi: 'ठीक है, {slot}। कौन सा दिन: {options}?',
    ta: 'சரி, {slot}. எந்த நாள்: {options}?',
  },
  ask_day_slot: {
    en: 'When should we deliver? Choose a day ({options}) and a time: morning, afternoon or evening.',
    hinglish: 'Kab deliver karein? Din chunein ({options}) aur time: subah, dopahar ya shaam.',
    hi: 'हम कब डिलीवर करें? दिन चुनिए ({options}) और समय: सुबह, दोपहर या शाम।',
    ta: 'எப்போது டெலிவரி செய்யலாம்? நாள் ({options}) மற்றும் நேரம்: காலை, மதியம் அல்லது மாலை.',
  },
  confirm_reattempt: {
    en: "To confirm: we'll deliver on {date}, {slot}. Reply YES to confirm, or tell me a different day or time.",
    hinglish: 'Confirm karein: delivery {date}, {slot} mein hogi. Sahi hai toh HAAN likhein, ya doosra din/time batayein.',
    hi: 'पुष्टि करें: डिलीवरी {date}, {slot} में होगी। सही है तो "हाँ" लिखिए, या कोई और दिन/समय बताइए।',
    ta: 'உறுதிசெய்ய: {date}, {slot} டெலிவரி செய்வோம். சரி என்றால் "ஆம்" என்று பதிலளியுங்கள், அல்லது வேறு நாள்/நேரம் சொல்லுங்கள்.',
  },
  door_word_other: {
    en: 'The door word is “{word}”. Share it only with the person receiving the parcel. The courier should say it first. If it is missing or wrong, they should not pay, and please tell us here.',
    hinglish: 'Door word “{word}” hai. Yeh sirf unhe batayein jo parcel lenge. Courier ko pehle bolna chahiye. Na bole ya galat bole toh paise na dein aur yahan batayein.',
    hi: 'डोर वर्ड “{word}” है। यह केवल उन्हें बताइए जो पार्सल लेंगे। कूरियर को पहले बोलना चाहिए। न बोले या गलत बोले तो पैसे न दें और यहाँ बताइए।',
    ta: 'சரிபார்ப்புச் சொல் “{word}”. பார்சலை வாங்குபவரிடம் மட்டும் இதைச் சொல்லுங்கள். கூரியர் முதலில் சொல்ல வேண்டும். சொல்லாவிட்டால் அல்லது தவறாகச் சொன்னால் பணம் கொடுக்காமல் இங்கே தெரிவிக்கவும்.',
  },
  door_word: {
    en: 'Your door word is “{word}”. Ask the courier to say it first. Keep it to yourself. If it is missing or wrong, do not pay and tell us here.',
    hinglish: 'Aapka door word “{word}” hai. Pehle courier se bulwaayein. Khud na batayein. Agar woh na bolein ya galat bolein toh paise na dein aur yahan batayein.',
    hi: 'आपका डोर वर्ड “{word}” है। पहले कूरियर से बुलवाएँ। ख़ुद न बताएँ। अगर वे न बताएँ या ग़लत बताएँ तो पैसे न दें और हमें यहाँ लिखें।',
    ta: 'உங்கள் சரிபார்ப்புச் சொல் “{word}”. கூரியரை முதலில் சொல்லச் சொல்லுங்கள். நீங்களே சொல்ல வேண்டாம். சொல்லாவிட்டால் அல்லது தவறாகச் சொன்னால் பணம் கொடுக்காமல் இங்கே தெரிவிக்கவும்.',
  },
  also_when: {
    en: 'If you want to choose the day too, just type it, for example "tomorrow evening".',
    hinglish: 'Din bhi chunna ho toh bas likh dein, jaise "kal shaam".',
    hi: 'दिन भी चुनना हो तो बस लिख दीजिए, जैसे "कल शाम"।',
    ta: 'நாளையும் தேர்வு செய்ய விரும்பினால் எழுதுங்கள், உதாரணம்: "நாளை மாலை".',
  },
  away_ask: {
    en: 'No problem. We can only re-deliver up to {last}. Could someone else receive it for you, like family, a neighbour or the security guard? If yes, tell me who. If not, just say no and I will ask our team.',
    hinglish: 'Koi baat nahi. Hum sirf {last} tak dobara deliver kar sakte hain. Kya koi aur aapke liye le sakta hai, jaise ghar wale, padosi ya security guard? Haan toh batayein kaun. Nahi toh "nahi" likhein, main team se poochhta hoon.',
    hi: 'कोई बात नहीं। हम केवल {last} तक दोबारा डिलीवर कर सकते हैं। क्या कोई और आपके लिए ले सकता है, जैसे घर वाले, पड़ोसी या सिक्योरिटी गार्ड? हाँ तो बताइए कौन। नहीं तो "नहीं" लिखिए, मैं टीम से पूछूँगा।',
    ta: 'பரவாயில்லை. {last} வரை மட்டுமே மீண்டும் டெலிவரி செய்ய முடியும். வீட்டில் உள்ளவர், பக்கத்து வீட்டுக்காரர் அல்லது காவலர் போல வேறு யாராவது உங்களுக்காக வாங்க முடியுமா? ஆம் என்றால் யார் என்று சொல்லுங்கள். இல்லையென்றால் "இல்லை" என்று எழுதுங்கள், எங்கள் குழுவிடம் கேட்கிறேன்.',
  },
  away_desk: {
    en: "I can't book a later day myself, so I've asked our delivery team to see what is possible. They'll reply here. If someone else can receive it by {last}, just tell me the day and time.",
    hinglish: 'Main khud iske baad ka din book nahi kar sakta, isliye maine delivery team ko dekhne ko kaha hai ki kya ho sakta hai. Woh yahin reply karenge. Agar {last} tak koi aur le sake, toh bas din aur time likh dein.',
    hi: 'मैं खुद इसके बाद का दिन बुक नहीं कर सकता, इसलिए मैंने डिलीवरी टीम से देखने को कहा है कि क्या हो सकता है। वे यहीं जवाब देंगे। अगर {last} तक कोई और ले सके, तो बस दिन और समय लिख दीजिए।',
    ta: 'அதற்குப் பிறகான நாளை என்னால் பதிவு செய்ய முடியாது. என்ன செய்யலாம் என்று பார்க்க எங்கள் டெலிவரி குழுவிடம் கேட்டிருக்கிறேன். அவர்கள் இங்கேயே பதிலளிப்பார்கள். {last}க்குள் வேறு யாராவது வாங்க முடிந்தால், நாளையும் நேரத்தையும் சொல்லுங்கள்.',
  },
  other_ok: {
    en: "Sure, I'll add a note for the courier to hand it to them.",
    hinglish: 'Theek hai, main courier ke liye note likh dunga ki parcel unhe de dein.',
    hi: 'ठीक है, मैं कूरियर के लिए नोट लिख दूँगा कि पार्सल उन्हें दे दें।',
    ta: 'சரி, பார்சலை அவர்களிடம் கொடுக்குமாறு கூரியருக்கு குறிப்பு எழுதுகிறேன்.',
  },
  other_cash: {
    en: 'Please leave ₹{amount} in cash with them, or tell me if you would rather pay online.',
    hinglish: 'Kripya unke paas ₹{amount} cash rakh dein, ya online pay karna ho toh batayein.',
    hi: 'कृपया उनके पास ₹{amount} नकद रख दीजिए, या ऑनलाइन भुगतान करना हो तो बताइए।',
    ta: 'அவர்களிடம் ₹{amount} பணம் கொடுத்து வையுங்கள், அல்லது ஆன்லைனில் செலுத்த விரும்பினால் சொல்லுங்கள்.',
  },
  part_payment: {
    en: 'The full amount has to be paid one way: ₹{amount} in cash at the door, or ₹{amount} online. I can\'t split it.',
    hinglish: 'Poora payment ek hi tarike se hota hai: ₹{amount} cash delivery par, ya ₹{amount} online. Aadha-aadha nahi ho sakta.',
    hi: 'पूरा भुगतान एक ही तरीके से होता है: डिलीवरी पर ₹{amount} नकद, या ₹{amount} ऑनलाइन। आधा-आधा नहीं हो सकता।',
    ta: 'முழுத் தொகையையும் ஒரே முறையில் செலுத்த வேண்டும்: டெலிவரியின்போது ₹{amount} பணமாக, அல்லது ₹{amount} ஆன்லைனில். பாதிப் பாதியாகச் செலுத்த முடியாது.',
  },
  open_box: {
    en: "I can't promise the parcel can be opened before you pay; that depends on {brand}. I've asked our team to reply to you here.",
    hinglish: 'Payment se pehle parcel kholne ka vaada main nahi kar sakta, ye {brand} par depend karta hai. Maine team se yahan jawab dene ko kaha hai.',
    hi: 'भुगतान से पहले पार्सल खोलने का वादा मैं नहीं कर सकता, यह {brand} पर निर्भर है। मैंने टीम से यहीं जवाब देने को कहा है।',
    ta: 'பணம் செலுத்தும் முன் பார்சலைத் திறக்கலாம் என்று என்னால் உறுதியளிக்க முடியாது; அது {brand}-ஐப் பொறுத்தது. இங்கே பதிலளிக்க எங்கள் குழுவிடம் கேட்டுள்ளேன்.',
  },
  needs_change: {
    en: "I'll tell the courier you need change, but I can't promise they'll have it. The amount is ₹{amount}, so exact cash is safest.",
    hinglish: 'Main courier ko bata dunga ki aapko chhutta chahiye, par pakka nahi keh sakta ki unke paas hoga. Amount ₹{amount} hai, ho sake toh utna hi cash rakhein.',
    hi: 'मैं कूरियर को बता दूँगा कि आपको छुट्टे चाहिए, पर पक्का नहीं कह सकता कि उनके पास होंगे। राशि ₹{amount} है, हो सके तो उतना ही नकद रखें।',
    ta: 'உங்களுக்குச் சில்லறை தேவை என்று கூரியரிடம் தெரிவிக்கிறேன், ஆனால் அவரிடம் இருக்கும் என்று உறுதியளிக்க முடியாது. தொகை ₹{amount}; சரியான பணத்தை வைத்திருப்பது நல்லது.',
  },
  door_word_ok: {
    en: 'Yes, your door word is “{word}”. If the courier said it first, you can pay ₹{amount} in cash. If you had to tell them, do not pay and write to us here.',
    hinglish: 'Haan, aapka door word “{word}” hai. Agar courier ne pehle khud bola hai toh ₹{amount} cash de sakte hain. Agar aapko batana pada toh paise na dein aur yahan likhein.',
    hi: 'हाँ, आपका डोर वर्ड “{word}” है। अगर कूरियर ने पहले ख़ुद बोला है तो ₹{amount} नकद दे सकते हैं। अगर आपको बताना पड़ा तो पैसे न दें और यहाँ लिखें।',
    ta: 'ஆம், உங்கள் சரிபார்ப்புச் சொல் “{word}”. கூரியர் முதலில் அதைச் சொன்னால் ₹{amount} பணமாகக் கொடுக்கலாம். நீங்கள் சொல்ல வேண்டியிருந்தால் பணம் கொடுக்காமல் இங்கே எழுதுங்கள்.',
  },
  unsafe_payment: {
    en: 'Do not pay or share an OTP. Never send money to a personal UPI ID. I’ve asked our team to check this delivery.',
    hinglish: 'Paise ya OTP na dein. Personal UPI ID par paise na bhejein. Maine team ko jaanch ke liye bataya hai.',
    hi: 'पैसे या ओटीपी न दें। किसी निजी UPI आईडी पर पैसे न भेजें। मैंने टीम से जाँच करने को कहा है।',
    ta: 'பணமோ OTP-யோ கொடுக்க வேண்டாம். தனிப்பட்ட UPI முகவரிக்குப் பணம் அனுப்ப வேண்டாம். சரிபார்க்க எங்கள் குழுவுக்குத் தெரிவித்துள்ளேன்.',
  },
  courier_lost: {
    en: 'I’ve asked the delivery team to help the courier find you. Please share a nearby landmark here for the team.',
    hinglish: 'Maine team se courier ko raasta batane ko kaha hai. Team ke liye paas ka koi landmark yahan batayein.',
    hi: 'मैंने टीम से कूरियर को रास्ता बताने के लिए कहा है। कृपया पास की कोई निशानी यहाँ लिखें।',
    ta: 'கூரியருக்கு வழிகாட்ட எங்கள் குழுவிடம் கேட்டுள்ளேன். அருகிலுள்ள ஓர் அடையாளத்தை இங்கே தெரிவிக்கவும்.',
  },
  delivery_disputed: {
    en: 'I’m sorry you haven’t received the parcel. I’ve asked our team to check the proof of delivery. Please keep your OTP private.',
    hinglish: 'Maaf kijiye, aapko parcel nahi mila. Maine team se delivery ka proof check karne ko kaha hai. OTP kisi ko na dein.',
    hi: 'खेद है कि आपको पार्सल नहीं मिला। मैंने टीम से डिलीवरी के सबूत की जाँच करने को कहा है। ओटीपी किसी को न दें।',
    ta: 'பார்சல் கிடைக்காததற்கு வருந்துகிறேன். டெலிவரி செய்ததற்கான சான்றைச் சரிபார்க்கக் குழுவிடம் கேட்டுள்ளேன். OTP-யைப் பகிர வேண்டாம்.',
  },
  reattempt_done: {
    en: 'Done ✅ Your delivery is scheduled for {date}, {slot}. Please keep your phone reachable. Thank you!',
    hinglish: 'Ho gaya ✅ Aapki delivery {date}, {slot} ke liye schedule hai. Kripya phone chalu rakhein. Dhanyavaad!',
    hi: 'हो गया ✅ आपकी डिलीवरी {date}, {slot} के लिए तय है। कृपया फ़ोन चालू रखें। धन्यवाद!',
    ta: 'முடிந்தது ✅ உங்கள் டெலிவரி {date}, {slot} அன்று திட்டமிடப்பட்டுள்ளது. தயவுசெய்து போனை ஆனில் வைத்திருங்கள். நன்றி!',
  },
  sunday: {
    en: "Sorry, we don't deliver on Sundays. The nearest available day is {suggestion}.",
    hinglish: 'Sorry, Sunday ko delivery nahi hoti. Sabse paas ka din {suggestion} hai.',
    hi: 'क्षमा करें, रविवार को डिलीवरी नहीं होती। सबसे नज़दीकी दिन {suggestion} है।',
    ta: 'மன்னிக்கவும், ஞாயிறு டெலிவரி இல்லை. அருகிலுள்ள நாள் {suggestion}.',
  },
  out_of_window: {
    en: 'We can only re-deliver within the next 3 days (not on Sundays): {options}. Which day works?',
    hinglish: 'Hum sirf agle 3 din mein dobara deliver kar sakte hain (Sunday nahi): {options}. Kaunsa din theek hai?',
    hi: 'हम केवल अगले 3 दिनों में दोबारा डिलीवर कर सकते हैं (रविवार नहीं): {options}। कौन सा दिन ठीक है?',
    ta: 'அடுத்த 3 நாட்களுக்குள் மட்டுமே மீண்டும் டெலிவரி செய்ய முடியும் (ஞாயிறு தவிர): {options}. எந்த நாள் வசதி?',
  },
  ask_address: {
    en: 'Please send your full address: house/flat number and street, a nearby landmark, and the 6-digit pincode.',
    hinglish: 'Kripya poora address bhejein: ghar/flat number aur street, paas ka landmark, aur 6-digit pincode.',
    hi: 'कृपया पूरा पता भेजिए: मकान/फ्लैट नंबर और गली, पास का लैंडमार्क, और 6 अंकों का पिनकोड।',
    ta: 'முழு முகவரியை அனுப்புங்கள்: வீடு/பிளாட் எண் மற்றும் தெரு, அருகிலுள்ள அடையாளம், 6 இலக்க பின்கோடு.',
  },
  ask_house: {
    en: 'Thanks. Please add your house or flat number so the courier can find you.',
    hinglish: 'Shukriya. Kripya ghar ya flat number bhi batayein taaki courier aap tak pahunch sake.',
    hi: 'धन्यवाद। कृपया मकान या फ्लैट नंबर भी बताइए ताकि कूरियर आप तक पहुँच सके।',
    ta: 'நன்றி. கூரியர் உங்களைக் கண்டுபிடிக்க வீடு அல்லது பிளாட் எண்ணையும் சேர்த்து அனுப்புங்கள்.',
  },
  ask_pincode: {
    en: 'Thanks. What is the 6-digit pincode?',
    hinglish: 'Shukriya. 6-digit pincode kya hai?',
    hi: 'धन्यवाद। 6 अंकों का पिनकोड क्या है?',
    ta: 'நன்றி. 6 இலக்க பின்கோடு என்ன?',
  },
  ask_landmark: {
    en: 'Thanks. Please share a nearby landmark (a shop, temple, school…) so the courier can find you.',
    hinglish: 'Shukriya. Paas ka koi landmark batayein (dukaan, mandir, school…) taaki courier aasani se pahunch sake.',
    hi: 'धन्यवाद। पास का कोई लैंडमार्क बताइए (दुकान, मंदिर, स्कूल…) ताकि कूरियर आसानी से पहुँच सके।',
    ta: 'நன்றி. கூரியர் எளிதில் கண்டுபிடிக்க அருகிலுள்ள அடையாளம் (கடை, கோவில், பள்ளி…) சொல்லுங்கள்.',
  },
  pincode_invalid: {
    en: "The pincode {pin} doesn't look right. Indian pincodes have 6 digits. Could you check and send it again?",
    hinglish: 'Pincode {pin} sahi nahi lag raha. Pincode 6 digit ka hota hai. Kripya check karke dobara bhejein.',
    hi: 'पिनकोड {pin} सही नहीं लग रहा। पिनकोड 6 अंकों का होता है। कृपया जाँचकर दोबारा भेजिए।',
    ta: 'பின்கோடு {pin} சரியாகத் தெரியவில்லை. பின்கோடு 6 இலக்கங்கள் கொண்டது. சரிபார்த்து மீண்டும் அனுப்புங்கள்.',
  },
  pincode_unserviceable: {
    en: "Sorry, we don't deliver to pincode {pin}. Could you double-check it and send the correct pincode?",
    hinglish: 'Sorry, pincode {pin} par hum deliver nahi karte. Kripya pincode check karke sahi pincode bhejein.',
    hi: 'क्षमा करें, पिनकोड {pin} पर हम डिलीवर नहीं करते। कृपया जाँचकर सही पिनकोड भेजिए।',
    ta: 'மன்னிக்கவும், பின்கோடு {pin}-க்கு டெலிவரி இல்லை. சரிபார்த்து சரியான பின்கோடை அனுப்புங்கள்.',
  },
  confirm_address: {
    en: 'To confirm, the new address is: {address}. Reply YES to confirm, or send the correction.',
    hinglish: 'Confirm karein, naya address hai: {address}. Sahi hai toh HAAN likhein, ya correction bhejein.',
    hi: 'पुष्टि करें, नया पता है: {address}। सही है तो "हाँ" लिखिए, या सुधार भेजिए।',
    ta: 'உறுதிசெய்ய, புதிய முகவரி: {address}. சரி என்றால் "ஆம்" என்று பதிலளியுங்கள், அல்லது திருத்தத்தை அனுப்புங்கள்.',
  },
  also_visit: {
    en: "And we'll deliver on {date}, {slot}. One YES confirms both.",
    hinglish: 'Aur delivery {date}, {slot} mein hogi. Ek HAAN se dono confirm ho jayenge.',
    hi: 'और डिलीवरी {date}, {slot} में होगी। एक "हाँ" से दोनों पक्के हो जाएँगे।',
    ta: 'மேலும் {date}, {slot} டெலிவரி செய்வோம். ஒரு "ஆம்" இரண்டையும் உறுதிசெய்யும்.',
  },
  review_note: {
    en: "I've also asked our delivery team to look at this chat. You can keep replying here.",
    hinglish: 'Maine delivery team ko bhi ye chat dekhne ko kaha hai. Aap yahan reply karte rahein.',
    hi: 'मैंने डिलीवरी टीम को भी यह चैट देखने को कहा है। आप यहाँ जवाब देते रहें।',
    ta: 'எங்கள் டெலிவரி குழுவையும் இந்த உரையாடலைப் பார்க்கச் சொல்லியிருக்கிறேன். நீங்கள் இங்கே தொடர்ந்து பதிலளிக்கலாம்.',
  },
  day_check: {
    en: 'Your {brand} delivery is on {date}, {slot}. Will someone be home to take it? Reply YES, or NO if it no longer works.',
    hinglish: 'Aapki {brand} delivery {date}, {slot} ko hai. Kya ghar par koi hoga? HAAN likhein, ya ab nahi ho payega toh NAHI likhein.',
    hi: 'आपकी {brand} डिलीवरी {date}, {slot} को है। क्या घर पर कोई होगा? "हाँ" लिखिए, या अब संभव न हो तो "नहीं" लिखिए।',
    ta: 'உங்கள் {brand} டெலிவரி {date}, {slot} அன்று வருகிறது. வீட்டில் யாராவது இருப்பார்களா? "ஆம்" என்று பதிலளியுங்கள், முடியாவிட்டால் "இல்லை" என்று அனுப்புங்கள்.',
  },
  day_check_cod: {
    en: 'Your {brand} delivery is on {date}, {slot}. Will someone be home, with ₹{amount} ready? Reply YES, or NO if it no longer works. No cash? Type "pay online".',
    hinglish: 'Aapki {brand} delivery {date}, {slot} ko hai. Kya ghar par koi hoga, aur ₹{amount} cash ready hai? HAAN likhein, ya ab nahi ho payega toh NAHI likhein. Cash nahi hai? "pay online" likhein.',
    hi: 'आपकी {brand} डिलीवरी {date}, {slot} को है। क्या घर पर कोई होगा, और ₹{amount} नकद तैयार हैं? "हाँ" लिखिए, या अब संभव न हो तो "नहीं" लिखिए। नकद नहीं है? "ऑनलाइन भुगतान" लिखिए।',
    ta: 'உங்கள் {brand} டெலிவரி {date}, {slot} அன்று வருகிறது. வீட்டில் யாராவது இருப்பார்களா, ₹{amount} பணம் தயாராக இருக்குமா? "ஆம்" என்று பதிலளியுங்கள், முடியாவிட்டால் "இல்லை" என்று அனுப்புங்கள். பணம் இல்லையா? "ஆன்லைனில் செலுத்துகிறேன்" என்று அனுப்புங்கள்.',
  },
  day_check_again: {
    en: 'Just to be sure: can the courier come on {date}, {slot}? Please reply YES or NO.',
    hinglish: 'Bas pakka karne ke liye: kya courier {date}, {slot} ko aa sakta hai? HAAN ya NAHI likhein.',
    hi: 'बस पक्का करने के लिए: क्या कूरियर {date}, {slot} को आ सकता है? "हाँ" या "नहीं" लिखिए।',
    ta: 'உறுதிப்படுத்த: கூரியர் {date}, {slot} வரலாமா? "ஆம்" அல்லது "இல்லை" என்று பதிலளியுங்கள்.',
  },
  day_check_yes: {
    en: 'Thank you 👍 The visit stays as booked: {date}, {slot}.',
    hinglish: 'Dhanyavaad 👍 Delivery wahi rahegi: {date}, {slot}.',
    hi: 'धन्यवाद 👍 डिलीवरी वही रहेगी: {date}, {slot}।',
    ta: 'நன்றி 👍 டெலிவரி அப்படியே இருக்கும்: {date}, {slot}.',
  },
  day_check_no: {
    en: "Thanks for telling us in time. I've asked our delivery team to help you here in the chat. Until they do, the visit on {date}, {slot} is still booked.",
    hinglish: 'Pehle batane ke liye dhanyavaad. Maine delivery team se isi chat mein madad karne ko kaha hai. Tab tak {date}, {slot} ki delivery book hi hai.',
    hi: 'पहले बताने के लिए धन्यवाद। मैंने डिलीवरी टीम से इसी चैट में आपकी मदद करने को कहा है। तब तक {date}, {slot} की डिलीवरी बुक ही है।',
    ta: 'முன்கூட்டியே சொன்னதற்கு நன்றி. இந்த உரையாடலில் உதவுமாறு எங்கள் டெலிவரி குழுவிடம் கேட்டுள்ளேன். அதுவரை {date}, {slot} டெலிவரி பதிவிலேயே இருக்கும்.',
  },
  address_done: {
    en: 'Done ✅ Your address is updated and the courier will use it on the next delivery attempt. Thank you!',
    hinglish: 'Ho gaya ✅ Aapka address update ho gaya hai, courier agli delivery mein isi ka use karega. Dhanyavaad!',
    hi: 'हो गया ✅ आपका पता अपडेट हो गया है, कूरियर अगली डिलीवरी में इसी का उपयोग करेगा। धन्यवाद!',
    ta: 'முடிந்தது ✅ உங்கள் முகவரி புதுப்பிக்கப்பட்டது, அடுத்த டெலிவரியில் கூரியர் இதைப் பயன்படுத்துவார். நன்றி!',
  },
  confirm_prepaid: {
    en: "Sure! We'll switch your order to online payment and send a secure payment link for ₹{amount}. Reply YES to confirm.",
    hinglish: 'Bilkul! Hum aapka order online payment par switch karke ₹{amount} ka secure payment link bhejenge. Confirm karne ke liye HAAN likhein.',
    hi: 'ज़रूर! हम आपका ऑर्डर ऑनलाइन भुगतान पर बदलकर ₹{amount} का सुरक्षित पेमेंट लिंक भेजेंगे। पुष्टि के लिए "हाँ" लिखिए।',
    ta: 'சரி! உங்கள் ஆர்டரை ஆன்லைன் பேமென்ட்டுக்கு மாற்றி ₹{amount}-க்கான பாதுகாப்பான பேமென்ட் லிங்க் அனுப்புகிறோம். உறுதிசெய்ய "ஆம்" என்று பதிலளியுங்கள்.',
  },
  simulated_prepaid: {
    en: 'Simulated payment switch complete. No payment will be taken.',
    hinglish: 'Demo mein payment mode badal gaya. Koi paise nahi lagenge.',
    hi: 'डेमो में भुगतान का तरीका बदल गया। कोई पैसा नहीं लिया जाएगा।',
    ta: 'மாதிரியில் பணம் செலுத்தும் முறை மாறியது. பணம் எதுவும் வசூலிக்கப்படாது.',
  },
  prepaid_done: {
    en: "Done ✅ Pay securely here: {link}. Once it's paid, we'll deliver on the next attempt with no cash needed.",
    hinglish: 'Ho gaya ✅ Yahan secure payment karein: {link}. Payment ke baad agli delivery mein cash ki zarurat nahi hogi.',
    hi: 'हो गया ✅ यहाँ सुरक्षित भुगतान करें: {link}। भुगतान के बाद अगली डिलीवरी में नकद की ज़रूरत नहीं होगी।',
    ta: 'முடிந்தது ✅ இங்கே பாதுகாப்பாகச் செலுத்துங்கள்: {link}. செலுத்திய பின் அடுத்த டெலிவரியில் பணம் தேவையில்லை.',
  },
  confirm_rto: {
    en: "Understood. Sometimes a family member places the order. If you're sure you don't want it, we'll stop the delivery and return it to the seller. Reply YES to confirm the return, or tell us a day to deliver.",
    hinglish: 'Samajh gaye. Kabhi kabhi ghar ka koi aur order kar deta hai. Agar aapko pakka nahi chahiye, toh hum delivery rok kar order seller ko wapas bhej denge. Return confirm karne ke liye HAAN likhein, ya delivery ka din batayein.',
    hi: 'समझ गए। कभी-कभी परिवार का कोई सदस्य ऑर्डर कर देता है। अगर आपको पक्का नहीं चाहिए, तो हम डिलीवरी रोककर ऑर्डर विक्रेता को वापस भेज देंगे। वापसी की पुष्टि के लिए "हाँ" लिखिए, या डिलीवरी का दिन बताइए।',
    ta: 'புரிகிறது. சில நேரம் குடும்பத்தில் வேறொருவர் ஆர்டர் செய்திருக்கலாம். உங்களுக்கு நிச்சயமாக வேண்டாம் என்றால், டெலிவரியை நிறுத்தி விற்பனையாளருக்குத் திருப்பி அனுப்புவோம். உறுதிசெய்ய "ஆம்" என்று பதிலளியுங்கள், அல்லது டெலிவரி நாளைச் சொல்லுங்கள்.',
  },
  rto_done: {
    en: "Done. The order will be returned to the seller and we won't attempt delivery again. Thank you for letting us know.",
    hinglish: 'Ho gaya. Order seller ko wapas bhej diya jayega aur dobara delivery nahi hogi. Batane ke liye shukriya.',
    hi: 'हो गया। ऑर्डर विक्रेता को वापस भेज दिया जाएगा और दोबारा डिलीवरी नहीं होगी। बताने के लिए धन्यवाद।',
    ta: 'முடிந்தது. ஆர்டர் விற்பனையாளருக்குத் திருப்பி அனுப்பப்படும், மீண்டும் டெலிவரி முயற்சி இருக்காது. தெரிவித்ததற்கு நன்றி.',
  },
  no_promise: {
    en: "I'm sorry, I can't offer discounts or refunds. I can arrange a new delivery at a time that suits you, or return the order if you don't want it. What would you like?",
    hinglish: 'Maaf kijiye, main koi discount ya refund offer nahi kar sakta. Main aapke time par dobara delivery arrange kar sakta hoon, ya agar order nahi chahiye toh return kar sakte hain. Aap kya chahenge?',
    hi: 'क्षमा करें, मैं कोई छूट या रिफंड नहीं दे सकता। मैं आपके समय पर दोबारा डिलीवरी करवा सकता हूँ, या अगर ऑर्डर नहीं चाहिए तो उसे वापस भेज सकते हैं। आप क्या चाहेंगे?',
    ta: 'மன்னிக்கவும், தள்ளுபடி அல்லது ரீஃபண்ட் வழங்க இயலாது. உங்களுக்கு வசதியான நேரத்தில் மீண்டும் டெலிவரி செய்யலாம், அல்லது வேண்டாம் என்றால் ஆர்டரைத் திருப்பி அனுப்பலாம். என்ன செய்யலாம்?',
  },
  abuse_close: {
    en: "I'm sorry for the trouble. I'll stop here. If you need help with this order, you can reach our support team at {ops}. Have a good day.",
    hinglish: 'Pareshani ke liye maafi chahte hain. Main yahin rukta hoon. Is order mein madad chahiye toh hamari support team se {ops} par baat karein. Aapka din shubh ho.',
    hi: 'असुविधा के लिए क्षमा करें। मैं यहीं रुकता हूँ। इस ऑर्डर में मदद चाहिए तो हमारी सपोर्ट टीम से {ops} पर संपर्क करें। आपका दिन शुभ हो।',
    ta: 'சிரமத்திற்கு மன்னிக்கவும். இத்துடன் நிறுத்துகிறேன். இந்த ஆர்டரில் உதவி தேவைப்பட்டால் எங்கள் உதவிக் குழுவை {ops} என்ற எண்ணில் தொடர்பு கொள்ளுங்கள். நல்ல நாள்.',
  },
  optout_done: {
    en: "You've been unsubscribed. We won't message you again about this order.",
    hinglish: 'Aapko unsubscribe kar diya gaya hai. Is order ke baare mein aapko dobara message nahi aayega.',
    hi: 'आपको अनसब्सक्राइब कर दिया गया है। इस ऑर्डर के बारे में आपको दोबारा संदेश नहीं भेजा जाएगा।',
    ta: 'நீங்கள் குழுவிலகப்பட்டீர்கள். இந்த ஆர்டர் பற்றி இனி உங்களுக்குச் செய்தி அனுப்ப மாட்டோம்.',
  },
  redirect: {
    en: 'I can only help with your {brand} delivery here. {question}',
    hinglish: 'Main yahan sirf aapki {brand} delivery mein madad kar sakta hoon. {question}',
    hi: 'मैं यहाँ केवल आपकी {brand} डिलीवरी में मदद कर सकता हूँ। {question}',
    ta: 'இங்கே உங்கள் {brand} டெலிவரிக்கு மட்டுமே உதவ முடியும். {question}',
  },
  q_schedule: {
    en: 'When should we deliver it: which day and time?',
    hinglish: 'Delivery kab karein: kaunsa din aur time?',
    hi: 'डिलीवरी कब करें: कौन सा दिन और समय?',
    ta: 'எப்போது டெலிவரி செய்யலாம்: எந்த நாள், எந்த நேரம்?',
  },
  q_address: {
    en: 'Could you send your full address with the pincode so we can deliver?',
    hinglish: 'Deliver karne ke liye kripya pincode ke saath poora address bhejein.',
    hi: 'डिलीवरी के लिए कृपया पिनकोड के साथ पूरा पता भेजिए।',
    ta: 'டெலிவரி செய்ய பின்கோடுடன் முழு முகவரியை அனுப்புங்கள்.',
  },
  q_cod: {
    en: 'Would you like to pay online, or should we deliver again with cash on delivery?',
    hinglish: 'Kya aap online pay karna chahenge, ya hum cash on delivery ke saath dobara aayein?',
    hi: 'क्या आप ऑनलाइन भुगतान करना चाहेंगे, या हम कैश ऑन डिलीवरी के साथ दोबारा आएँ?',
    ta: 'ஆன்லைனில் செலுத்த விரும்புகிறீர்களா, அல்லது கேஷ் ஆன் டெலிவரியுடன் மீண்டும் வரலாமா?',
  },
  ask_change: {
    en: 'No problem. What should I change? Tell me the correct day, time or details.',
    hinglish: 'Koi baat nahi. Kya badlun? Sahi din, time ya details batayein.',
    hi: 'कोई बात नहीं। क्या बदलूँ? सही दिन, समय या विवरण बताइए।',
    ta: 'பரவாயில்லை. எதை மாற்ற வேண்டும்? சரியான நாள், நேரம் அல்லது விவரங்களைச் சொல்லுங்கள்.',
  },
  reminder: {
    en: 'Hi {name}, just checking in about your {brand} delivery. Reply here so we can deliver it, or reply STOP to stop messages.',
    hinglish: 'Namaste {name}, aapki {brand} delivery ke baare mein yaad dila rahe hain. Delivery ke liye yahan reply karein, ya messages band karne ke liye STOP likhein.',
    hi: 'नमस्ते {name}, आपकी {brand} डिलीवरी के बारे में याद दिला रहे हैं। डिलीवरी के लिए यहाँ जवाब दीजिए, या संदेश बंद करने के लिए STOP लिखिए।',
    ta: 'வணக்கம் {name}, உங்கள் {brand} டெலிவரி பற்றி நினைவூட்டுகிறோம். டெலிவரிக்கு இங்கே பதிலளியுங்கள், அல்லது செய்திகளை நிறுத்த STOP என்று அனுப்புங்கள்.',
  },
  already_done: {
    en: "This is already taken care of ✅ If you need anything else, please contact {ops}.",
    hinglish: 'Ye pehle hi ho chuka hai ✅ Aur kuch chahiye toh {ops} par sampark karein.',
    hi: 'यह पहले ही हो चुका है ✅ और कुछ चाहिए तो {ops} पर संपर्क करें।',
    ta: 'இது ஏற்கனவே முடிந்துவிட்டது ✅ வேறு ஏதாவது தேவைப்பட்டால் {ops} என்ற எண்ணில் தொடர்பு கொள்ளுங்கள்.',
  },
  address_review: {
    en: 'Your booking is still in place. I’ve asked our team to check the address. Please send the corrected address and pincode here.',
    hinglish: 'Booking abhi bhi hai. Maine team se address check karne ko kaha hai. Sahi address aur pincode yahan bhejein.',
    hi: 'आपकी बुकिंग बनी हुई है। मैंने टीम से पता जाँचने को कहा है। सही पता और पिनकोड यहाँ भेजें।',
    ta: 'உங்கள் முன்பதிவு அப்படியே உள்ளது. முகவரியைச் சரிபார்க்கக் குழுவிடம் கேட்டுள்ளேன். சரியான முகவரியையும் பின்கோடையும் இங்கே அனுப்புங்கள்.',
  },
  change_waiting: {
    en: "Your change is with our team; they'll reply to you here. Until then, your earlier booking stays as it is.",
    hinglish: 'Aapka badlaav hamari team ke paas hai, wo yahin jawab denge. Tab tak pehle wali booking waisi hi rahegi.',
    hi: 'आपका बदलाव हमारी टीम के पास है, वे यहीं जवाब देंगे। तब तक पहले वाली बुकिंग वैसी ही रहेगी।',
    ta: 'உங்கள் மாற்றக் கோரிக்கை எங்கள் குழுவிடம் உள்ளது; இங்கேயே பதிலளிப்பார்கள். அதுவரை முந்தைய பதிவு அப்படியே இருக்கும்.',
  },
  address_first: {
    en: "Got it. Let's save the new address first, then I'll confirm that with you.",
    hinglish: 'Theek hai. Pehle naya address save kar lete hain, phir wo bhi confirm karenge.',
    hi: 'ठीक है। पहले नया पता सेव कर लेते हैं, फिर वह भी पक्का करेंगे।',
    ta: 'சரி. முதலில் புதிய முகவரியைப் பதிவு செய்வோம், பிறகு அதையும் உறுதிசெய்கிறேன்.',
  },
  change_after_done: {
    en: "Your request is already booked. To change it, our team will contact you shortly, or you can call {ops}.",
    hinglish: 'Aapki request pehle se book hai. Badlaav ke liye hamari team jald aapse sampark karegi, ya aap {ops} par call kar sakte hain.',
    hi: 'आपका अनुरोध पहले से दर्ज है। बदलाव के लिए हमारी टीम जल्द आपसे संपर्क करेगी, या आप {ops} पर कॉल कर सकते हैं।',
    ta: 'உங்கள் கோரிக்கை ஏற்கனவே பதிவு செய்யப்பட்டுள்ளது. மாற்ற வேண்டுமானால் எங்கள் குழு விரைவில் தொடர்பு கொள்ளும், அல்லது {ops} என்ற எண்ணை அழைக்கலாம்.',
  },
  tms_delay: {
    en: "Thanks! I've noted it and I'm updating our system. You'll get a confirmation here shortly.",
    hinglish: 'Shukriya! Maine note kar liya hai aur system update kar raha hoon. Thodi der mein yahan confirmation mil jayega.',
    hi: 'धन्यवाद! मैंने नोट कर लिया है और सिस्टम अपडेट कर रहा हूँ। थोड़ी देर में यहाँ पुष्टि मिल जाएगी।',
    ta: 'நன்றி! குறித்துக்கொண்டேன், எங்கள் அமைப்பைப் புதுப்பிக்கிறேன். விரைவில் இங்கே உறுதிப்படுத்தல் வரும்.',
  },
  write_failed: {
    en: "Sorry, I couldn't update that right now. Our team will contact you shortly to sort it out.",
    hinglish: 'Sorry, abhi ye update nahi ho paya. Hamari team jald aapse sampark karke ise theek karegi.',
    hi: 'क्षमा करें, अभी यह अपडेट नहीं हो पाया। हमारी टीम जल्द आपसे संपर्क करके इसे ठीक करेगी।',
    ta: 'மன்னிக்கவும், இப்போது புதுப்பிக்க முடியவில்லை. எங்கள் குழு விரைவில் தொடர்பு கொண்டு சரிசெய்யும்.',
  },
  propose_slot: {
    en: 'No problem. Shall we come on {date}, {slot}? Reply YES to book it, or tell me a day and time that suits you.',
    hinglish: 'Koi baat nahi. Kya hum {date}, {slot} ko aayein? Book karne ke liye HAAN likhein, ya apna din aur time batayein.',
    hi: 'कोई बात नहीं। क्या हम {date}, {slot} को आएँ? बुक करने के लिए "हाँ" लिखिए, या अपना दिन और समय बताइए।',
    ta: 'பரவாயில்லை. {date}, {slot} வரலாமா? பதிவு செய்ய "ஆம்" என்று பதிலளியுங்கள், அல்லது உங்களுக்கு வசதியான நாள், நேரம் சொல்லுங்கள்.',
  },
  propose_not_day: {
    en: "Okay, not {excluded}. Shall we come on {date}, {slot} instead? Reply YES to book it, or tell me another day and time.",
    hinglish: 'Theek hai, {excluded} nahi. Kya hum {date}, {slot} ko aayein? Book karne ke liye HAAN likhein, ya doosra din aur time batayein.',
    hi: 'ठीक है, {excluded} नहीं। क्या हम {date}, {slot} को आएँ? बुक करने के लिए "हाँ" लिखिए, या कोई और दिन और समय बताइए।',
    ta: 'சரி, {excluded} வேண்டாம். அதற்குப் பதிலாக {date}, {slot} வரலாமா? பதிவு செய்ய "ஆம்" என்று பதிலளியுங்கள், அல்லது வேறு நாள், நேரம் சொல்லுங்கள்.',
  },
  address_later: {
    en: "No problem. Whenever you're ready, send your full address with house number, a landmark and the 6-digit pincode, and we'll deliver.",
    hinglish: 'Koi baat nahi. Jab bhi time mile, ghar number, landmark aur 6-digit pincode ke saath poora address bhej dijiye, hum deliver kar denge.',
    hi: 'कोई बात नहीं। जब भी समय मिले, मकान नंबर, लैंडमार्क और 6 अंकों के पिनकोड के साथ पूरा पता भेज दीजिए, हम डिलीवर कर देंगे।',
    ta: 'பரவாயில்லை. நேரம் கிடைக்கும்போது வீட்டு எண், அடையாளம், 6 இலக்க பின்கோடுடன் முழு முகவரியை அனுப்புங்கள், டெலிவரி செய்கிறோம்.',
  },
  clarify: {
    en: "Sorry, I didn't quite get that. {question}",
    hinglish: 'Maaf kijiye, main samajh nahi paya. {question}',
    hi: 'क्षमा करें, मैं समझ नहीं पाया। {question}',
    ta: 'மன்னிக்கவும், எனக்குப் புரியவில்லை. {question}',
  },
  note_line: {
    en: 'Note for the courier: "{note}"',
    hinglish: 'Courier ke liye note: "{note}"',
    hi: 'कूरियर के लिए नोट: "{note}"',
    ta: 'கூரியருக்கான குறிப்பு: "{note}"',
  },
  status_pending: {
    en: "The last delivery attempt was unsuccessful. I can't see the courier's live location. We can arrange another attempt here.",
    hinglish: 'Pichhli baar delivery nahi ho paayi. Mujhe courier ki live location nahi dikhti. Yahan dobara delivery tay kar sakte hain.',
    hi: 'पिछली बार डिलीवरी नहीं हो पाई। मुझे कूरियर की मौजूदा लोकेशन नहीं दिखती। हम यहीं दोबारा डिलीवरी तय कर सकते हैं।',
    ta: 'கடந்த முறை டெலிவரி செய்ய முடியவில்லை. கூரியர் இப்போது எங்கிருக்கிறார் என என்னால் பார்க்க முடியாது. இங்கே மீண்டும் டெலிவரிக்கு ஏற்பாடு செய்யலாம்.',
  },
  bot_identity: {
    en: "I'm Dellivery's automated delivery assistant. Type “agent please” if you'd like to talk to a person.",
    hinglish: 'Main Dellivery ka automated assistant hoon. Kisi insaan se baat karne ke liye “agent please” likhein.',
    hi: 'मैं Dellivery का स्वचालित सहायक हूँ। किसी व्यक्ति से बात करने के लिए “agent please” लिखें।',
    ta: 'நான் Dellivery-யின் தானியங்கி உதவியாளர். எங்கள் குழுவில் ஒருவருடன் பேச “agent please” என அனுப்புங்கள்.',
  },
  approval_wait: {
    en: "Thank you. Our delivery team is checking this. You'll get the confirmation here in the chat.",
    hinglish: 'Shukriya. Hamari delivery team ise check kar rahi hai. Confirmation isi chat mein milega.',
    hi: 'धन्यवाद। हमारी डिलीवरी टीम इसे जाँच रही है। पुष्टि इसी चैट में मिलेगी।',
    ta: 'நன்றி. எங்கள் டெலிவரி குழு இதைச் சரிபார்க்கிறது. உறுதிப்படுத்தல் இந்த உரையாடலிலேயே வரும்.',
  },
  approval_declined: {
    en: "Our team couldn't confirm that. Please tell me another day or time, or the correct details.",
    hinglish: 'Hamari team ise confirm nahi kar payi. Koi aur din ya time, ya sahi details batayein.',
    hi: 'हमारी टीम इसकी पुष्टि नहीं कर पाई। कृपया कोई और दिन या समय, या सही विवरण बताइए।',
    ta: 'எங்கள் குழுவால் இதை உறுதிப்படுத்த முடியவில்லை. வேறு நாள் அல்லது நேரம், அல்லது சரியான விவரங்களைச் சொல்லுங்கள்.',
  },
  desk_ack: {
    en: "I've asked our delivery team to help you here in the chat.",
    hinglish: 'Maine delivery team se isi chat mein aapki madad karne ko kaha hai.',
    hi: 'मैंने डिलीवरी टीम से इसी चैट में आपकी मदद करने को कहा है।',
    ta: 'இந்த உரையாடலில் உங்களுக்கு உதவுமாறு எங்கள் டெலிவரி குழுவிடம் கேட்டுள்ளேன்.',
  },
  cash_ack: {
    en: "I've kept cash on delivery. No payment link is needed.",
    hinglish: 'Cash on delivery hi rakha hai. Payment link ki zarurat nahi hai.',
    hi: 'कैश ऑन डिलीवरी ही रखा है। पेमेंट लिंक की ज़रूरत नहीं है।',
    ta: 'டெலிவரியின்போது பணமாகச் செலுத்தலாம். பணம் செலுத்தும் இணைப்பு தேவையில்லை.',
  },
  status_booked: {
    en: 'Your delivery is booked for {date}, {slot}. Please keep your phone reachable.',
    hinglish: 'Aapki delivery {date}, {slot} ke liye booked hai. Kripya phone chalu rakhein.',
    hi: 'आपकी डिलीवरी {date}, {slot} के लिए बुक है। कृपया फ़ोन चालू रखें।',
    ta: 'உங்கள் டெலிவரி {date}, {slot} அன்று பதிவு செய்யப்பட்டுள்ளது. தயவுசெய்து போனை ஆனில் வைத்திருங்கள்.',
  },
  wrong_number_ack: {
    en: "Sorry for the trouble. We'll stop messaging this number.",
    hinglish: 'Pareshani ke liye maafi. Hum is number par message bhejna band kar denge.',
    hi: 'असुविधा के लिए क्षमा करें। हम इस नंबर पर संदेश भेजना बंद कर देंगे।',
    ta: 'சிரமத்திற்கு மன்னிக்கவும். இந்த எண்ணுக்கு செய்தி அனுப்புவதை நிறுத்துகிறோம்.',
  },
  callback_ack: {
    en: 'Sure. A member of our team will call you shortly about this delivery.',
    hinglish: 'Zaroor. Hamari team ka ek member is delivery ke baare mein jald aapko call karega.',
    hi: 'ज़रूर। हमारी टीम का एक सदस्य इस डिलीवरी के बारे में जल्द आपको कॉल करेगा।',
    ta: 'நிச்சயமாக. இந்த டெலிவரி பற்றி எங்கள் குழுவைச் சேர்ந்த ஒருவர் விரைவில் உங்களை அழைப்பார்.',
  },
  calling_now: {
    en: "Sure, we're calling you now from our delivery line.",
    hinglish: 'Zaroor, hum abhi aapko apni delivery line se call kar rahe hain.',
    hi: 'ज़रूर, हम अभी आपको अपनी डिलीवरी लाइन से कॉल कर रहे हैं।',
    ta: 'நிச்சயமாக, இப்போது எங்கள் டெலிவரி லைனிலிருந்து உங்களை அழைக்கிறோம்.',
  },
  handoff_unclear: {
    en: "I'll ask a member of our team to help you with this. They'll reply here shortly.",
    hinglish: 'Main hamari team ke ek member ko is mein madad ke liye bula raha hoon. Woh jald yahan reply karenge.',
    hi: 'मैं हमारी टीम के एक सदस्य को इसमें मदद के लिए बुला रहा हूँ। वे जल्द यहाँ जवाब देंगे।',
    ta: 'இதற்கு உதவ எங்கள் குழுவைச் சேர்ந்த ஒருவரை அழைக்கிறேன். அவர் விரைவில் இங்கே பதிலளிப்பார்.',
  },
  ops_joined: {
    en: 'A member of our delivery team has joined this chat.',
    hinglish: 'Hamari delivery team ka ek member is chat mein jud gaya hai.',
    hi: 'हमारी डिलीवरी टीम का एक सदस्य इस चैट में जुड़ गया है।',
    ta: 'எங்கள் டெலிவரி குழுவைச் சேர்ந்த ஒருவர் இந்த உரையாடலில் இணைந்துள்ளார்.',
  },
  hello: {
    en: "Hi! I'm here to help with your {brand} delivery.",
    hinglish: "Namaste! Main aapki {brand} delivery mein madad ke liye hoon.",
    hi: "नमस्ते! मैं आपकी {brand} डिलीवरी में मदद के लिए हूँ।",
    ta: "வணக்கம்! உங்கள் {brand} டெலிவரிக்கு உதவ இருக்கிறேன்.",
  },
  complaint_ack: {
    en: "I'm sorry about that. I've recorded what you told me so our team can check it with the courier.",
    hinglish: "Iske liye maafi chahte hain. Aapki baat note kar li hai, hamari team courier se iski jaanch karegi.",
    hi: "इसके लिए हमें खेद है। आपकी बात दर्ज कर ली है, हमारी टीम कूरियर से इसकी जाँच करेगी।",
    ta: "இதற்கு வருந்துகிறோம். நீங்கள் சொன்னதைப் பதிவு செய்துள்ளேன், எங்கள் குழு கூரியரிடம் விசாரிக்கும்.",
  },
  received_ack: {
    en: "Thanks for telling me. Our records still show it as not delivered, so a member of our team will check this. You don't need to do anything.",
    hinglish: "Batane ke liye shukriya. Hamare record mein ye abhi bhi undelivered hai, isliye hamari team ise check karegi. Aapko kuch karne ki zarurat nahi.",
    hi: "बताने के लिए धन्यवाद। हमारे रिकॉर्ड में यह अभी भी डिलीवर नहीं दिख रहा, इसलिए हमारी टीम इसकी जाँच करेगी। आपको कुछ करने की ज़रूरत नहीं है।",
    ta: "சொன்னதற்கு நன்றி. எங்கள் பதிவில் இது இன்னும் டெலிவரி ஆகவில்லை என்றே உள்ளது, எங்கள் குழு சரிபார்க்கும். நீங்கள் எதுவும் செய்ய வேண்டாம்.",
  },
  paid_ack: {
    en: "Thanks for telling me. Please don't pay again for now. A member of our team will check your payment and reply here.",
    hinglish: "Batane ke liye shukriya. Abhi dobara payment mat kijiye. Hamari team aapka payment check karke yahan reply karegi.",
    hi: "बताने के लिए धन्यवाद। अभी दोबारा भुगतान मत कीजिए। हमारी टीम आपका भुगतान जाँचकर यहाँ जवाब देगी।",
    ta: "சொன்னதற்கு நன்றி. இப்போது மீண்டும் பணம் செலுத்த வேண்டாம். எங்கள் குழு உங்கள் கட்டணத்தைச் சரிபார்த்து இங்கே பதிலளிக்கும்.",
  },
  damaged_ack: {
    en: "I'm sorry about that. A member of our team will look into the problem with the item and reply here.",
    hinglish: "Iske liye maafi chahte hain. Hamari team item ki is samasya ko dekhegi aur yahan reply karegi.",
    hi: "इसके लिए हमें खेद है। हमारी टीम सामान की इस समस्या को देखेगी और यहाँ जवाब देगी।",
    ta: "இதற்கு வருந்துகிறோம். பொருளில் உள்ள பிரச்சினையை எங்கள் குழு பார்த்து இங்கே பதிலளிக்கும்.",
  },
  bereaved_ack: {
    en: "I'm very sorry for your loss. You don't need to do anything now. A member of our team will take care of this order, and you can reach them at {ops}.",
    hinglish: 'Aapke is dukh ke liye humein bahut afsos hai. Abhi aapko kuch karne ki zaroorat nahi hai. Hamari team is order ko sambhaal legi, aap {ops} par baat kar sakte hain.',
    hi: 'आपके इस दुख के लिए हमें बहुत अफ़सोस है। अभी आपको कुछ करने की ज़रूरत नहीं है। हमारी टीम इस ऑर्डर को संभाल लेगी, आप {ops} पर बात कर सकते हैं।',
    ta: 'உங்கள் இழப்பிற்கு ஆழ்ந்த இரங்கல்கள். இப்போது நீங்கள் எதுவும் செய்ய வேண்டியதில்லை. இந்த ஆர்டரை எங்கள் குழு கவனித்துக்கொள்ளும், {ops} என்ற எண்ணில் தொடர்பு கொள்ளலாம்.',
  },
  other_language: {
    en: "Sorry, I can only read English, Hindi and Tamil. I've asked a member of our team to help you here.",
    hinglish: 'Maaf kijiye, main sirf English, Hindi aur Tamil padh sakta hoon. Maine hamari team ke ek member ko madad ke liye bulaya hai.',
    hi: 'माफ़ कीजिए, मैं सिर्फ़ अंग्रेज़ी, हिंदी और तमिल पढ़ सकता हूँ। मैंने हमारी टीम के एक सदस्य को मदद के लिए बुलाया है।',
    ta: 'மன்னிக்கவும், என்னால் ஆங்கிலம், இந்தி, தமிழ் மட்டுமே படிக்க முடியும். உதவ எங்கள் குழுவில் ஒருவரை அழைத்துள்ளேன்.',
  },
  legal_ack: {
    en: "I'm sorry it has come to this. I'm passing it to a member of our team now. You can also reach them at {ops}.",
    hinglish: "Is pareshani ke liye maafi chahte hain. Main ise abhi hamari team ko de raha hoon. Aap {ops} par bhi baat kar sakte hain.",
    hi: "इस परेशानी के लिए हमें खेद है। मैं इसे अभी हमारी टीम को दे रहा हूँ। आप {ops} पर भी बात कर सकते हैं।",
    ta: "இந்தச் சிரமத்திற்கு வருந்துகிறோம். இதை இப்போதே எங்கள் குழுவிடம் ஒப்படைக்கிறேன். {ops} என்ற எண்ணிலும் தொடர்பு கொள்ளலாம்.",
  },
  price_info: {
    en: "Our record shows ₹{amount} for this order. If that looks wrong, our team will check it with the seller.",
    hinglish: "Hamare record mein is order ka amount ₹{amount} hai. Agar ye galat hai toh hamari team seller se check karegi.",
    hi: "हमारे रिकॉर्ड में इस ऑर्डर की राशि ₹{amount} है। अगर यह गलत है तो हमारी टीम विक्रेता से जाँच करेगी।",
    ta: "எங்கள் பதிவில் இந்த ஆர்டரின் தொகை ₹{amount}. இது தவறாக இருந்தால், எங்கள் குழு விற்பனையாளரிடம் சரிபார்க்கும்.",
  },
  number_ack: {
    en: "Noted. Our team will update the contact number for this delivery.",
    hinglish: "Note kar liya. Hamari team is delivery ka contact number update karegi.",
    hi: "दर्ज कर लिया। हमारी टीम इस डिलीवरी का संपर्क नंबर अपडेट करेगी।",
    ta: "குறித்துக்கொண்டேன். இந்த டெலிவரிக்கான தொடர்பு எண்ணை எங்கள் குழு புதுப்பிக்கும்.",
  },
  item_fixed: {
    en: "I can't change the item, size or colour here. Please ask {brand} about that. I can arrange the delivery or a return.",
    hinglish: "Main yahan item, size ya colour nahi badal sakta. Iske liye {brand} se baat karein. Main delivery ya return arrange kar sakta hoon.",
    hi: "मैं यहाँ सामान, साइज़ या रंग नहीं बदल सकता। इसके लिए कृपया {brand} से बात करें। मैं डिलीवरी या वापसी की व्यवस्था कर सकता हूँ।",
    ta: "பொருள், அளவு அல்லது நிறத்தை இங்கே மாற்ற முடியாது. அதற்கு {brand}-ஐத் தொடர்பு கொள்ளுங்கள். டெலிவரி அல்லது ரிட்டர்ன் ஏற்பாடு செய்ய முடியும்.",
  },
  pickup_ack: {
    en: "I can't confirm a pickup here. Our team will check if it's possible and tell you. Or we can bring it to you.",
    hinglish: "Main yahan pickup confirm nahi kar sakta. Hamari team check karke batayegi. Ya hum ise aap tak pahuncha sakte hain.",
    hi: "मैं यहाँ पिकअप की पुष्टि नहीं कर सकता। हमारी टीम जाँचकर बताएगी। या हम इसे आप तक पहुँचा सकते हैं।",
    ta: "நேரில் எடுத்துச் செல்வதை இங்கே உறுதிசெய்ய முடியாது. எங்கள் குழு சரிபார்த்துச் சொல்லும். அல்லது நாங்களே கொண்டு வரலாம்.",
  },
  otp_info: {
    en: "Please never share an OTP or password in this chat. Give a delivery code only to the courier at your door, once you have the parcel.",
    hinglish: "Kripya is chat mein OTP ya password kabhi na bhejein. Delivery code sirf darwaze par courier ko dein, parcel milne ke baad.",
    hi: "कृपया इस चैट में OTP या पासवर्ड कभी न भेजें। डिलीवरी कोड सिर्फ़ दरवाज़े पर कूरियर को दें, पार्सल मिलने के बाद।",
    ta: "இந்த உரையாடலில் OTP அல்லது கடவுச்சொல்லை ஒருபோதும் பகிர வேண்டாம். பார்சல் கிடைத்த பிறகு, வாசலில் கூரியரிடம் மட்டும் டெலிவரி குறியீட்டைச் சொல்லுங்கள்.",
  },
  order_info: {
    en: "This is Dellivery, the courier for your {brand} order: {item}, ₹{amount}.",
    hinglish: "Ye Dellivery hai, aapke {brand} order ka courier: {item}, ₹{amount}.",
    hi: "यह Dellivery है, आपके {brand} ऑर्डर का कूरियर: {item}, ₹{amount}।",
    ta: "இது Dellivery, உங்கள் {brand} ஆர்டரின் கூரியர்: {item}, ₹{amount}.",
  },
  courier_left: {
    en: "The courier has already moved on, so I'll arrange another visit.",
    hinglish: "Courier wahan se nikal chuka hai, isliye main dobara visit arrange karta hoon.",
    hi: "कूरियर वहाँ से निकल चुका है, इसलिए मैं दोबारा आने की व्यवस्था करता हूँ।",
    ta: "கூரியர் ஏற்கனவே கிளம்பிவிட்டார், அதனால் மீண்டும் வர ஏற்பாடு செய்கிறேன்.",
  },
  slot_first: {
    en: "Morning is our earliest delivery time.",
    hinglish: "Subah hamara sabse pehla delivery time hai.",
    hi: "सुबह हमारा सबसे पहला डिलीवरी समय है।",
    ta: "காலை தான் எங்களின் முதல் டெலிவரி நேரம்.",
  },
  slot_last: {
    en: "Evening is our latest delivery time.",
    hinglish: "Shaam hamara sabse aakhri delivery time hai.",
    hi: "शाम हमारा सबसे आख़िरी डिलीवरी समय है।",
    ta: "மாலை தான் எங்களின் கடைசி டெலிவரி நேரம்.",
  },
} satisfies Record<string, Table>;

export type TemplateKey = keyof typeof T;

const SLOT_LABELS: Record<Lang, Record<Slot, string>> = {
  en: { morning: 'morning', afternoon: 'afternoon', evening: 'evening' },
  hinglish: { morning: 'subah', afternoon: 'dopahar', evening: 'shaam' },
  hi: { morning: 'सुबह', afternoon: 'दोपहर', evening: 'शाम' },
  ta: { morning: 'காலை', afternoon: 'மதியம்', evening: 'மாலை' },
};

const WEEKDAY_LABELS: Record<Lang, string[]> = {
  en: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
  hinglish: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
  hi: ['रविवार', 'सोमवार', 'मंगलवार', 'बुधवार', 'गुरुवार', 'शुक्रवार', 'शनिवार'],
  ta: ['ஞாயிறு', 'திங்கள்', 'செவ்வாய்', 'புதன்', 'வியாழன்', 'வெள்ளி', 'சனி'],
};
const MONTH_LABELS: Record<Lang, string[]> = {
  en: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
  hinglish: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
  hi: ['जनवरी', 'फ़रवरी', 'मार्च', 'अप्रैल', 'मई', 'जून', 'जुलाई', 'अगस्त', 'सितंबर', 'अक्टूबर', 'नवंबर', 'दिसंबर'],
  ta: ['ஜனவரி', 'பிப்ரவரி', 'மார்ச்', 'ஏப்ரல்', 'மே', 'ஜூன்', 'ஜூலை', 'ஆகஸ்ட்', 'செப்டம்பர்', 'அக்டோபர்', 'நவம்பர்', 'டிசம்பர்'],
};
const NEAR: Record<Lang, (lm: string) => string> = {
  en: (lm) => `near ${lm}`,
  hinglish: (lm) => `${lm} ke paas`,
  hi: (lm) => `${lm} के पास`,
  ta: (lm) => `${lm} அருகில்`,
};

export function dateLabel(lang: Lang, isoDate: string): string {
  const [, m, d] = isoDate.split('-').map(Number);
  return `${WEEKDAY_LABELS[lang][dayOfWeek(isoDate)]}, ${d} ${MONTH_LABELS[lang][m - 1]}`;
}

const RELATIVE_DAY: Record<Lang, string[]> = {
  en: ['today', 'tomorrow', 'the day after tomorrow'],
  hinglish: ['aaj', 'kal', 'parso'],
  hi: ['आज', 'कल', 'परसों'],
  ta: ['இன்று', 'நாளை', 'நாளை மறுநாள்'],
};

/** "today" / "kal" / "நாளை": how the customer referred to a day they ruled out */
export function relativeDayLabel(lang: Lang, offset: number): string {
  return RELATIVE_DAY[lang][offset] ?? RELATIVE_DAY[lang][0];
}

export function slotLabel(lang: Lang, slot: Slot): string {
  return SLOT_LABELS[lang][slot];
}

/** already says where: "next to the temple", "school ke saamne" need no extra "near" */
const PLACED = /^(?:near|next to|opposite|opp\b|behind|beside|in front of)\b|\bke\s+(?:saamne|samne|peeche|paas|bagal)|के\s+(?:सामने|पीछे|पास|बगल)|எதிர|பின்னா|பக்கத்|அருக|அருகே|\b(?:ethir\w*|pakkath\w*|pinnad\w*)/i;
export function addressLabel(lang: Lang, a: { line1: string; landmark?: string; city: string; pincode: string }): string {
  return [a.line1, a.landmark ? (PLACED.test(a.landmark) ? a.landmark : NEAR[lang](a.landmark)) : null, `${a.city} – ${a.pincode}`].filter(Boolean).join(', ');
}

export type Tone = 'friendly' | 'formal';

export function render(lang: Lang, key: TemplateKey, vars: Record<string, string | number> = {}, tone: Tone = 'friendly'): string {
  const table = T[key] as Table;
  let text = table[lang] ?? table.en;
  text = text.replace(/\{(\w+)\}/g, (_, k: string) => (vars[k] !== undefined ? String(vars[k]) : `{${k}}`));
  // G2 brand tone: formal brands get no emoji and a formal greeting
  if (tone === 'formal') text = text.replace(/\s?✅/g, '').replace(/^Hi /, 'Dear ');
  return text;
}

export function opening(lang: Lang, reason: string, vars: Record<string, string | number>, tone: Tone = 'friendly'): string {
  const key = (`opening_${reason}` in T ? `opening_${reason}` : 'opening_CUSTOMER_NOT_REACHABLE') as TemplateKey;
  const intro = INTRO[lang].replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? ''));
  const body = render(lang, key, vars, tone);
  const greeting = tone === 'formal' ? intro.replace(/^Hi /, 'Dear ') : intro;
  return `${greeting} ${body}\n\n${FOOTER[lang]}`;
}
