use crate::models::{BookSource, LegacyBookSource};
use crate::storage::stable_id;

/// Built-in preset book sources (including classic Biquge-style templates & migrated rules).
pub fn builtin_presets() -> Vec<BookSource> {
    vec![
        BookSource {
            id: "preset-xbqg777".into(),
            name: "新笔趣阁 (通用模板)".into(),
            host: "https://www.xbqg777.com".into(),
            group: "笔趣阁系列".into(),
            enabled: true,
            search_url: "https://www.xbqg777.com/search?keyword=%s".into(),
            search_method: "GET".into(),
            search_params: String::new(),
            charset: "utf-8".into(),
            book_name_rule: "div.title".into(),
            book_url_rule: "div.card > a::attr(href)".into(),
            book_author_rule: "div.author".into(),
            chapter_page_rule: String::new(),
            chapter_title_rule: "div.chapter.container ol li a".into(),
            chapter_url_rule: "div.chapter.container ol li a::attr(href)".into(),
            chapter_next_url_rule: String::new(),
            chapter_next_keyword_rule: String::new(),
            chapter_next_keyword: String::new(),
            content_rule: "#article".into(),
            content_next_url_rule: String::new(),
            content_next_keyword_rule: String::new(),
            content_next_keyword: String::new(),
            content_filter_regex: String::new(),
        },
        BookSource {
            id: "preset-bqquge".into(),
            name: "笔趣阁 (bqquge)".into(),
            host: "https://www.bqquge.org".into(),
            group: "笔趣阁系列".into(),
            enabled: true,
            search_url: "https://www.bqquge.org/s?q=%s".into(),
            search_method: "GET".into(),
            search_params: String::new(),
            charset: "utf-8".into(),
            book_name_rule: ".bookbox h4.bookname a".into(),
            book_url_rule: ".bookbox h4.bookname a::attr(href)".into(),
            book_author_rule: ".bookbox .author".into(),
            chapter_page_rule: String::new(),
            chapter_title_rule: ".listmain dl dd a".into(),
            chapter_url_rule: ".listmain dl dd a::attr(href)".into(),
            chapter_next_url_rule: String::new(),
            chapter_next_keyword_rule: String::new(),
            chapter_next_keyword: String::new(),
            content_rule: "#chaptercontent, #content".into(),
            content_next_url_rule: String::new(),
            content_next_keyword_rule: String::new(),
            content_next_keyword: String::new(),
            content_filter_regex: String::new(),
        },
        BookSource {
            id: "preset-byqg".into(),
            name: "笔趣阁 (byqg)".into(),
            host: "https://www.byqg.cc".into(),
            group: "笔趣阁系列".into(),
            enabled: true,
            search_url: "https://www.byqg.cc/s?q=%s".into(),
            search_method: "GET".into(),
            search_params: String::new(),
            charset: "utf-8".into(),
            book_name_rule: ".bookinfo h4.bookname a".into(),
            book_url_rule: ".bookinfo h4.bookname a::attr(href)".into(),
            book_author_rule: ".bookinfo .author".into(),
            chapter_page_rule: String::new(),
            chapter_title_rule: ".listmain dl dd a".into(),
            chapter_url_rule: ".listmain dl dd a::attr(href)".into(),
            chapter_next_url_rule: String::new(),
            chapter_next_keyword_rule: String::new(),
            chapter_next_keyword: String::new(),
            content_rule: "#chaptercontent, #content".into(),
            content_next_url_rule: String::new(),
            content_next_keyword_rule: String::new(),
            content_next_keyword: String::new(),
            content_filter_regex: String::new(),
        },
        BookSource {
            id: "preset-biquge-classic".into(),
            name: "经典笔趣阁结构 (listmain / #content)".into(),
            host: "https://www.biquge.co".into(),
            group: "笔趣阁系列".into(),
            enabled: true,
            search_url: "https://www.biquge.co/search.php?q=%s".into(),
            search_method: "GET".into(),
            search_params: String::new(),
            charset: "utf-8".into(),
            book_name_rule: ".result-game-item-title-link, .bookname a".into(),
            book_url_rule: ".result-game-item-title-link::attr(href), .bookname a::attr(href)".into(),
            book_author_rule: ".result-game-item-info-tag:nth-of-type(1) span:nth-of-type(2), .author".into(),
            chapter_page_rule: String::new(),
            chapter_title_rule: "#list dl dd a, .listmain dl dd a".into(),
            chapter_url_rule: "#list dl dd a::attr(href), .listmain dl dd a::attr(href)".into(),
            chapter_next_url_rule: String::new(),
            chapter_next_keyword_rule: String::new(),
            chapter_next_keyword: String::new(),
            content_rule: "#content, #chaptercontent, #booktxt".into(),
            content_next_url_rule: String::new(),
            content_next_keyword_rule: String::new(),
            content_next_keyword: "下一页".into(),
            content_filter_regex: String::new(),
        },
        BookSource {
            id: "preset-jjwxc".into(),
            name: "晋江文学城".into(),
            host: "https://www.jjwxc.net".into(),
            group: "综合小说站".into(),
            enabled: true,
            search_url: "https://www.jjwxc.net/search.php?kw=%s&t=1".into(),
            search_method: "GET".into(),
            search_params: String::new(),
            charset: "gbk".into(),
            book_name_rule: "//h3[@class='title']/a".into(),
            book_url_rule: "//h3[@class='title']/a/@href".into(),
            book_author_rule: "//div[@class='info']/a".into(),
            chapter_page_rule: String::new(),
            chapter_title_rule: "//span[@itemprop=\"headline\"]/div[1]".into(),
            chapter_url_rule: "//span[@itemprop=\"headline\"]/div[1]/a[1]/@href | //span[@itemprop=\"headline\"]/div[1]/a[1]/@rel".into(),
            chapter_next_url_rule: String::new(),
            chapter_next_keyword_rule: String::new(),
            chapter_next_keyword: String::new(),
            content_rule: "//*[@id=\"paragraph_comment_content\"] | div.novelbody".into(),
            content_next_url_rule: String::new(),
            content_next_keyword_rule: String::new(),
            content_next_keyword: String::new(),
            content_filter_regex: String::new(),
        },
        BookSource {
            id: "preset-tangsan".into(),
            name: "唐三中文".into(),
            host: "http://www.xtangsanshu.info".into(),
            group: "笔趣阁系列".into(),
            enabled: true,
            search_url: "http://www.xtangsanshu.info/s.php?ie=utf-8&s=&q=%s".into(),
            search_method: "GET".into(),
            search_params: String::new(),
            charset: "utf-8".into(),
            book_name_rule: "//*[@class='bookname']/a".into(),
            book_url_rule: "//*[@class='bookname']/a/@href".into(),
            book_author_rule: "//*[@class='author']".into(),
            chapter_page_rule: String::new(),
            chapter_title_rule: "//div[@class='listmain']/dl/dd[position()>12]/a".into(),
            chapter_url_rule: "//div[@class='listmain']/dl/dd[position()>12]/a/@href".into(),
            chapter_next_url_rule: String::new(),
            chapter_next_keyword_rule: String::new(),
            chapter_next_keyword: String::new(),
            content_rule: "#content".into(),
            content_next_url_rule: String::new(),
            content_next_keyword_rule: String::new(),
            content_next_keyword: String::new(),
            content_filter_regex: String::new(),
        },
        BookSource {
            id: "preset-wensang".into(),
            name: "文桑小说".into(),
            host: "http://www.wensang.net".into(),
            group: "综合小说站".into(),
            enabled: true,
            search_url: "http://www.wensang.net/home/search".into(),
            search_method: "POST".into(),
            search_params: "action=search&q=%s".into(),
            charset: "utf-8".into(),
            book_name_rule: "//*[@id=\"sitebox\"]/dl/dd[1]/h3/a".into(),
            book_url_rule: "//*[@id=\"sitebox\"]/dl/dd[1]/h3/a/@href".into(),
            book_author_rule: "//*[@id=\"sitebox\"]/dl/dd[2]/span[1]".into(),
            chapter_page_rule: String::new(),
            chapter_title_rule: "//*[@id=\"allChapter\"]/ul/li/a".into(),
            chapter_url_rule: "//*[@id=\"allChapter\"]/ul/li/a/@href".into(),
            chapter_next_url_rule: String::new(),
            chapter_next_keyword_rule: String::new(),
            chapter_next_keyword: String::new(),
            content_rule: "#BookText".into(),
            content_next_url_rule: String::new(),
            content_next_keyword_rule: String::new(),
            content_next_keyword: String::new(),
            content_filter_regex: String::new(),
        },
        BookSource {
            id: "preset-jpxs".into(),
            name: "精品小说".into(),
            host: "https://jpxs123.top".into(),
            group: "综合小说站".into(),
            enabled: true,
            search_url: "https://jpxs123.top/e/search/indexsearch.php".into(),
            search_method: "POST".into(),
            search_params: "keyboard=%s&show=title&classid=0".into(),
            charset: "gbk".into(),
            book_name_rule: "//div[@class='bk_right']/h3/a".into(),
            book_url_rule: "//div[@class='bk_right']/h3/a/@href".into(),
            book_author_rule: String::new(),
            chapter_page_rule: String::new(),
            chapter_title_rule: "//div[@class='book_list clearfix']/ul/li/a".into(),
            chapter_url_rule: "//div[@class='book_list clearfix']/ul/li/a/@href".into(),
            chapter_next_url_rule: String::new(),
            chapter_next_keyword_rule: String::new(),
            chapter_next_keyword: String::new(),
            content_rule: "//div[@class='read_chapterDetail']/p".into(),
            content_next_url_rule: String::new(),
            content_next_keyword_rule: String::new(),
            content_next_keyword: String::new(),
            content_filter_regex: String::new(),
        },
    ]
}

fn is_unsupported_legacy_api(item: &LegacyBookSource) -> bool {
    let combined = format!(
        "{}\n{}\n{}\n{}",
        item.book_name_xpath,
        item.book_mainpage_xpath,
        item.chapter_title_xpath,
        item.chapter_url_xpath
    );
    combined.contains("concat(")
        || combined.contains("/data/")
        || item.title.to_ascii_lowercase().contains("[api]")
}

/// Parse native Reader v4 `BookSource` JSON or legacy binbyu/Reader `misc/bs.json` items.
///
/// Native v4 and legacy formats are strictly separated: once detected as native v4,
/// missing/empty required fields are reported as errors and never fall back to legacy
/// conversion (which would fabricate phantom sources with empty names/rules).
pub fn parse_import_sources(json_str: &str) -> Result<Vec<BookSource>, String> {
    let value: serde_json::Value = serde_json::from_str(json_str)
        .map_err(|e| format!("无法解析书源 JSON 格式: {e}"))?;

    let items: Vec<serde_json::Value> = match value {
        serde_json::Value::Array(arr) => arr,
        serde_json::Value::Object(obj) => vec![serde_json::Value::Object(obj)],
        _ => return Err("书源 JSON 必须是书源对象或书源数组".into()),
    };
    if items.is_empty() {
        return Err("书源 JSON 数组不能为空".into());
    }

    let is_native_v4 = items.iter().any(|v| {
        v.get("searchUrl").is_some() || (v.get("name").is_some() && v.get("title").is_none())
    });

    if is_native_v4 {
        let mut out = Vec::with_capacity(items.len());
        for (idx, item_val) in items.iter().enumerate() {
            let pos = idx + 1;
            let obj = item_val.as_object().ok_or_else(|| {
                format!("第 {pos} 条书源不是有效的 JSON 对象（需包含 id/name/host/searchUrl）")
            })?;
            let missing: Vec<&str> = ["id", "name", "host", "searchUrl"]
                .into_iter()
                .filter(|key| obj.get(*key).and_then(|v| v.as_str()).is_none())
                .collect();
            if !missing.is_empty() {
                return Err(format!(
                    "第 {pos} 条原生书源缺少必填字符串字段 {}（原生书源需包含 id/name/host/searchUrl）",
                    missing.join("/")
                ));
            }
            let source: BookSource = serde_json::from_value(item_val.clone()).map_err(|e| {
                format!("第 {pos} 条原生书源解析失败（需包含 id/name/host/searchUrl 等合法字段）: {e}")
            })?;
            if source.name.trim().is_empty() {
                return Err(format!("第 {pos} 条原生书源的名称 name 不能为空"));
            }
            if source.host.trim().is_empty() {
                return Err(format!("第 {pos} 条原生书源的 host 不能为空"));
            }
            if source.search_url.trim().is_empty() {
                return Err(format!("第 {pos} 条原生书源的搜索地址 searchUrl 不能为空"));
            }
            if source.id.trim().is_empty() {
                return Err(format!("第 {pos} 条原生书源的 id 不能为空"));
            }
            out.push(source);
        }
        return Ok(out);
    }

    // Legacy binbyu/Reader bs.json format
    let legacy: Vec<LegacyBookSource> = serde_json::from_value(serde_json::Value::Array(items))
        .map_err(|e| format!("无法解析书源 JSON 格式: {e}"))?;

    let mut out = Vec::with_capacity(legacy.len());
    for item in legacy {
        if item.title.trim().is_empty() && item.host.trim().is_empty() {
            continue;
        }
        let charset = match item.query_charset {
            1 => "utf-8",
            2 => "gbk",
            _ => "auto",
        };
        let filter = if item.content_filter_type == 2 {
            item.content_filter_keyword.clone()
        } else if item.content_filter_type == 1 && !item.content_filter_keyword.is_empty() {
            regex::escape(&item.content_filter_keyword)
        } else {
            String::new()
        };
        let unsupported_api = is_unsupported_legacy_api(&item);

        out.push(BookSource {
            id: format!(
                "legacy-{}",
                stable_id(&format!("{}-{}", item.title, item.host))
            ),
            name: item.title,
            host: item.host,
            group: if unsupported_api {
                "导入书源 (暂不支持API)".into()
            } else {
                "导入书源".into()
            },
            enabled: !unsupported_api,
            search_url: item.query_url,
            search_method: if item.query_method == 1 {
                "POST".into()
            } else {
                "GET".into()
            },
            search_params: item.query_params,
            charset: charset.into(),
            book_name_rule: item.book_name_xpath,
            book_url_rule: item.book_mainpage_xpath,
            book_author_rule: item.book_author_xpath,
            chapter_page_rule: if item.enable_chapter_page {
                item.chapter_page_xpath
            } else {
                String::new()
            },
            chapter_title_rule: item.chapter_title_xpath,
            chapter_url_rule: item.chapter_url_xpath,
            chapter_next_url_rule: if item.enable_chapter_next {
                item.chapter_next_url_xpath
            } else {
                String::new()
            },
            chapter_next_keyword_rule: if item.enable_chapter_next {
                item.chapter_next_keyword_xpath
            } else {
                String::new()
            },
            chapter_next_keyword: if item.enable_chapter_next {
                item.chapter_next_keyword
            } else {
                String::new()
            },
            content_rule: item.content_xpath,
            content_next_url_rule: if item.enable_content_next {
                item.content_next_url_xpath
            } else {
                String::new()
            },
            content_next_keyword_rule: if item.enable_content_next {
                item.content_next_keyword_xpath
            } else {
                String::new()
            },
            content_next_keyword: if item.enable_content_next {
                item.content_next_keyword
            } else {
                String::new()
            },
            content_filter_regex: filter,
        });
    }

    if out.is_empty() {
        return Err("JSON 中未包含有效书源".into());
    }
    Ok(out)
}

#[cfg(test)]
mod import_parse_tests {
    use super::parse_import_sources;

    fn v4_json(id: &str, name: &str) -> String {
        format!(
            r#"{{"id":"{id}","name":"{name}","host":"https://example.com","searchUrl":"https://example.com/s?q=%s","bookNameRule":".name"}}"#
        )
    }

    #[test]
    fn v4_missing_search_url_errors_without_legacy_fallback() {
        let json = r#"[{"id":"v4-missing","name":"本应叫测试源","host":"https://broken.example.com","bookNameRule":".name"}]"#;
        let err = parse_import_sources(json).expect_err("missing searchUrl must error");
        assert!(err.contains("第 1 条") && err.contains("searchUrl"), "{err}");
    }

    #[test]
    fn v4_first_item_blank_name_errors_without_washing_whole_batch() {
        let good = v4_json("ok-1", "合法书源");
        let bad_first = v4_json("bad-1", "   ");
        let err = parse_import_sources(&format!("[{bad_first},{good}]"))
            .expect_err("blank name must error");
        assert!(err.contains("第 1 条") && err.contains("name"), "{err}");
    }

    #[test]
    fn v4_single_object_and_legacy_single_object_and_array_succeed() {
        let single = parse_import_sources(&v4_json("v4-single", "单个 v4")).unwrap();
        assert_eq!(single.len(), 1);
        assert_eq!(single[0].id, "v4-single");
        assert_eq!(single[0].search_url, "https://example.com/s?q=%s");

        let legacy_obj = r#"{"title":"原版书源","host":"https://legacy.example.com","queryUrl":"https://legacy.example.com/s.php?q=%s","bookNameXpath":"//h3/a","bookMainpageXpath":"//h3/a/@href"}"#;
        let legacy_one = parse_import_sources(legacy_obj).unwrap();
        assert_eq!(legacy_one.len(), 1);
        assert_eq!(legacy_one[0].name, "原版书源");
        assert_eq!(legacy_one[0].search_url, "https://legacy.example.com/s.php?q=%s");
        assert!(legacy_one[0].id.starts_with("legacy-"));

        let legacy_arr = parse_import_sources(&format!("[{legacy_obj}]")).unwrap();
        assert_eq!(legacy_arr.len(), 1);
        assert_eq!(legacy_arr[0].name, "原版书源");
    }

    #[test]
    fn mixed_v4_and_legacy_items_error_and_empty_or_non_object_fail() {
        let v4 = v4_json("v4-a", "甲");
        let legacy = r#"{"title":"乙","host":"https://legacy.example.com","queryUrl":"https://legacy.example.com/?q=%s"}"#;
        let err = parse_import_sources(&format!("[{v4},{legacy}]")).expect_err("mixed must error");
        assert!(err.contains("第 2 条"), "{err}");

        assert!(parse_import_sources("[]").is_err());
        assert!(parse_import_sources("123").is_err());
        assert!(parse_import_sources("not json").is_err());
    }
}
