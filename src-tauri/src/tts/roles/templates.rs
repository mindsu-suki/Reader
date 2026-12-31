use super::types::VoiceTemplateInfo;

pub const DEFAULT_NARRATOR_VOICE: &str = "zh-CN-YunxiNeural";

pub fn builtin_voice_templates() -> Vec<VoiceTemplateInfo> {
    let rows: &[(&str, &str, &str, i32, i32, &str, &str)] = &[
        ("male_youth_bright", "阳光青年", "zh-CN-YunxiNeural", 3, 5, "male", "开朗、热血的青年男声"),
        ("male_youth_calm", "沉稳青年", "zh-CN-YunxiNeural", -3, -3, "male", "沉稳理性的青年男主声线"),
        ("male_teen_hot", "热血少年", "zh-CN-YunxiaNeural", 5, 8, "male", "有冲劲的少年声音"),
        ("male_teen_pure", "青涩少年", "zh-CN-YunxiaNeural", 9, 4, "male", "清亮稚嫩的少年声音"),
        ("male_mature", "成熟男性", "zh-CN-YunjianNeural", -3, -3, "male", "成熟稳重的成年男性"),
        ("male_authority", "威严男性", "zh-CN-YunjianNeural", -8, -6, "male", "威严低沉的上位者声线"),
        ("male_rough", "粗犷男性", "zh-CN-YunjianNeural", -6, 3, "male", "豪爽粗犷的壮汉声线"),
        ("male_elder", "年迈老者", "zh-CN-YunyangNeural", -12, -12, "male", "苍老缓慢的长者声音"),
        ("male_scholar", "儒雅男性", "zh-CN-YunyangNeural", -3, -5, "male", "温润儒雅的书生文士"),
        ("female_lively", "活泼少女", "zh-CN-XiaoyiNeural", 6, 8, "female", "活泼明快的少女声音"),
        ("female_innocent", "天真少女", "zh-CN-XiaoyiNeural", 9, 4, "female", "纯真清亮的少女声线"),
        ("female_gentle", "温柔女性", "zh-CN-XiaoxiaoNeural", 2, -3, "female", "温柔柔和的女性声音"),
        ("female_cold", "清冷女性", "zh-CN-XiaoxiaoNeural", -5, -6, "female", "清冷疏离的女子声线"),
        ("female_mature", "成熟女性", "zh-CN-XiaoxiaoNeural", -7, -3, "female", "成熟知性的女性声音"),
        ("female_elder", "年长女性", "zh-CN-XiaoxiaoNeural", -10, -12, "female", "年迈慈祥的女性声音"),
        ("female_mysterious", "神秘女性", "zh-CN-XiaoyiNeural", -6, -8, "female", "神秘低柔的女性声线"),
    ];
    rows.iter()
        .map(|(id, name, voice, pitch, rate, gender, desc)| VoiceTemplateInfo {
            id: id.to_string(),
            name: name.to_string(),
            voice: voice.to_string(),
            pitch: *pitch,
            rate: *rate,
            gender: gender.to_string(),
            description: desc.to_string(),
        })
        .collect()
}

pub fn find_template(id: &str) -> Option<VoiceTemplateInfo> {
    builtin_voice_templates().into_iter().find(|t| t.id == id)
}

pub fn filter_templates_excluding_voice(excluded_voice: &str) -> Vec<VoiceTemplateInfo> {
    let excluded = excluded_voice.trim();
    let all = builtin_voice_templates();
    let filtered: Vec<VoiceTemplateInfo> = all
        .iter()
        .filter(|t| t.voice != excluded)
        .cloned()
        .collect();
    if filtered.is_empty() {
        all
    } else {
        filtered
    }
}

pub fn normalize_emotion(raw: &str) -> String {
    match raw.trim().to_lowercase().as_str() {
        "happy" | "joy" | "joyful" | "excited" | "开心" | "高兴" | "喜悦" => "happy".into(),
        "angry" | "anger" | "rage" | "furious" | "愤怒" | "生气" | "暴怒" => "angry".into(),
        "sad" | "sorrow" | "sadness" | "grief" | "悲伤" | "难过" | "伤心" => "sad".into(),
        "fear" | "afraid" | "fearful" | "scared" | "恐惧" | "害怕" | "惊慌" => "fear".into(),
        "cold" | "冷漠" | "冷淡" | "冰冷" => "cold".into(),
        "surprised" | "surprise" | "惊讶" | "震惊" | "意外" => "surprised".into(),
        "weak" | "tired" | "frail" | "虚弱" | "疲惫" => "weak".into(),
        "whisper" | "soft" | "quiet" | "低声" | "耳语" | "轻语" => "whisper".into(),
        _ => "neutral".to_string(),
    }
}

pub fn normalize_gender(raw: &str) -> String {
    match raw.trim().to_lowercase().as_str() {
        "male" | "m" | "男" | "男性" | "男人" => "male".to_string(),
        "female" | "f" | "女" | "女性" | "女人" => "female".to_string(),
        _ => "unknown".to_string(),
    }
}

pub fn normalize_age_group(raw: &str) -> String {
    match raw.trim().to_lowercase().as_str() {
        "child" | "kid" | "孩童" | "儿童" => "child".to_string(),
        "youth" | "teen" | "teenager" | "少年" | "少女" => "youth".to_string(),
        "young_adult" | "young" | "青年" | "年轻" => "young_adult".to_string(),
        "middle_aged" | "middle" | "中年" => "middle_aged".to_string(),
        "elder" | "elderly" | "old" | "老年" | "年迈" | "老人" => "elder".to_string(),
        _ => "unknown".to_string(),
    }
}

pub fn is_generic_role_name(name: &str) -> bool {
    let n = name.trim();
    if n.is_empty() {
        return true;
    }
    const GENERIC: &[&str] = &[
        "他", "她", "它", "他们", "她们", "众人", "大家", "人群", "对方", "神秘说话人",
        "店小二", "小二", "掌柜", "守卫", "侍卫", "士兵", "门卫", "路人", "路人甲", "群众",
        "围观者", "围观群众", "弟子", "门人", "侍女", "丫鬟", "仆人", "下人", "婢女", "家丁",
        "黑衣人", "白衣人", "灰衣人", "红衣人", "紫衣人", "青衣人", "蒙面人", "神秘人", "陌生人",
        "男子", "女子", "男人", "女人", "老者", "老人", "老妇", "老妇人", "老妪", "老头",
        "少年", "少女", "青年", "中年人", "中年男子", "中年妇女", "孩童", "小孩", "孩子",
        "声音", "有人", "一道声音", "沙哑的声音", "苍老的声音",
    ];
    if GENERIC.iter().any(|g| *g == n) {
        return true;
    }
    // Guard 1 / Guard甲 etc.
    let short_generic_prefixes = ["守卫", "侍卫", "弟子", "士兵", "路人", "黑衣人", "白衣人", "侍女"];
    if n.chars().count() <= 5 {
        for p in short_generic_prefixes {
            if let Some(rest) = n.strip_prefix(p) {
                if rest.is_empty()
                    || rest.chars().all(|c| c.is_ascii_digit() || "一二三四五六七八九十甲乙丙丁".contains(c))
                {
                    return true;
                }
            }
        }
    }
    false
}

pub fn contains_any(haystack: &str, words: &[&str]) -> bool {
    words.iter().any(|w| haystack.contains(w))
}

fn n_is_female_alias(name: &str) -> bool {
    matches!(
        name.trim(),
        "她" | "她们" | "少女" | "少女们" | "女子" | "姑娘" | "仙子" | "女修" | "女人"
    )
}

/// Pick an initial voice template id from character traits.
pub fn select_template_id(
    gender: &str,
    age_group: &str,
    personality: &[String],
    name: &str,
    hint: &str,
) -> String {
    let joined = format!("{} {} {}", personality.join(" "), hint, name);
    let mut g = normalize_gender(gender);
    if g == "unknown" {
        if contains_any(name, &["女", "娘", "姑", "姐", "妹", "姨", "婆", "婶", "嫂", "妇", "妃", "姬", "仙姑", "师太"]) {
            g = "female".to_string();
        } else if contains_any(name, &["爷", "叔", "伯", "父", "爹", "兄", "弟", "哥", "王", "皇", "帝", "将军", "公子"]) {
            g = "male".to_string();
        }
    }
    if n_is_female_alias(name) && g == "unknown" {
        g = "female".to_string();
    }
    let age = normalize_age_group(age_group);
    if g == "female" {
        if age == "elder" || contains_any(&joined, &["老妇", "婆婆", "嬷嬷", "老妪"]) {
            return "female_elder".into();
        }
        if contains_any(&joined, &["冷", "冰", "傲", "疏离", "淡漠", "高冷", "清冷"]) {
            return "female_cold".into();
        }
        if contains_any(&joined, &["神秘", "妖异", "妩媚", "蛊惑", "阴柔", "妖娆"]) {
            return "female_mysterious".into();
        }
        if age == "middle_aged" || contains_any(&joined, &["成熟", "御姐", "女王", "夫人", "掌门夫人"]) {
            return "female_mature".into();
        }
        if contains_any(&joined, &["天真", "纯真", "柔弱", "单纯", "乖巧", "腼腆"]) {
            return "female_innocent".into();
        }
        if age == "youth" || age == "child" || contains_any(&joined, &["活泼", "开朗", "俏皮", "跳脱", "灵动", "少女", "可爱"]) {
            return "female_lively".into();
        }
        return "female_gentle".into();
    }

    if age == "elder" || contains_any(&joined, &["老", "长老", "老祖", "祖师", "翁", "叟"]) {
        if contains_any(&joined, &["威严", "霸气", "宗主", "掌门", "帝王", "皇", "威压", "冷厉"]) {
            return "male_authority".into();
        }
        return "male_elder".into();
    }
    if contains_any(&joined, &["威严", "霸气", "冷酷", "宗主", "掌门", "帝王", "皇", "魔尊", "反派", "枭雄"]) {
        return "male_authority".into();
    }
    if contains_any(&joined, &["粗犷", "豪迈", "暴躁", "壮汉", "山贼", "莽", "豪放", "粗鲁"]) {
        return "male_rough".into();
    }
    if contains_any(&joined, &["儒雅", "书生", "文士", "温和", "博学", "儒雅随和", "夫子"]) {
        return "male_scholar".into();
    }
    if age == "middle_aged" || contains_any(&joined, &["中年", "大叔", "成熟"]) {
        return "male_mature".into();
    }
    if age == "youth" || contains_any(&joined, &["少年", "小童", "孩童"]) {
        if contains_any(&joined, &["热血", "冲动", "好战", "顽皮"]) {
            return "male_teen_hot".into();
        }
        return "male_teen_pure".into();
    }
    if contains_any(&joined, &["热血", "阳光", "开朗", "豪爽", "跳脱"]) {
        return "male_youth_bright".into();
    }
    "male_youth_calm".into()
}

pub fn template_defaults(id: &str) -> (String, String, i32, i32) {
    if let Some(t) = find_template(id) {
        (t.id, t.voice, t.pitch, t.rate)
    } else {
        let fallback = find_template("male_youth_calm").unwrap();
        (fallback.id, fallback.voice, fallback.pitch, fallback.rate)
    }
}

fn fallback_template_for_preference(preferred_id: &str, pool: &[VoiceTemplateInfo]) -> VoiceTemplateInfo {
    let preferred = find_template(preferred_id);
    let preferred_gender = preferred.as_ref().map(|t| t.gender.as_str()).unwrap_or("male").to_string();
    let preferred_age_elder = preferred_id.contains("elder");
    let preferred_age_teen = preferred_id.contains("teen") || preferred_id.contains("lively") || preferred_id.contains("innocent");
    let mut best: Option<(i32, &VoiceTemplateInfo)> = None;
    for t in pool {
        let mut score = 0;
        if t.gender == preferred_gender.as_str() {
            score += 10;
        }
        if preferred_age_elder && (t.id.contains("elder") || t.id.contains("scholar")) {
            score += 4;
        }
        if preferred_age_teen && (t.id.contains("teen") || t.id.contains("lively") || t.id.contains("innocent")) {
            score += 4;
        }
        if preferred.as_ref().map(|p| p.voice != t.voice).unwrap_or(true) {
            score += 1;
        }
        if best.map(|(b, _)| score > b).unwrap_or(true) {
            best = Some((score, t));
        }
    }
    best.map(|(_, t)| t.clone()).unwrap_or_else(|| pool[0].clone())
}

pub fn select_template_id_excluding(
    gender: &str,
    age_group: &str,
    personality: &[String],
    name: &str,
    hint: &str,
    excluded_voice: &str,
) -> String {
    let preferred = select_template_id(gender, age_group, personality, name, hint);
    let excluded = excluded_voice.trim();
    if find_template(&preferred).map(|t| t.voice != excluded).unwrap_or(false) {
        return preferred;
    }
    let pool = filter_templates_excluding_voice(excluded);
    if pool.is_empty() {
        return preferred;
    }
    fallback_template_for_preference(&preferred, &pool).id
}

pub fn template_defaults_excluding(id: &str, excluded_voice: &str) -> (String, String, i32, i32) {
    let excluded = excluded_voice.trim();
    if find_template(id).map(|t| t.voice != excluded).unwrap_or(false) {
        return template_defaults(id);
    }
    let pool = filter_templates_excluding_voice(excluded);
    if pool.is_empty() {
        return template_defaults(id);
    }
    let fallback = fallback_template_for_preference(id, &pool);
    (fallback.id, fallback.voice, fallback.pitch, fallback.rate)
}
