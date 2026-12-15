"""Sinh bộ dữ liệu fine-tune QLoRA (Unsloth / ChatML) cho qwen2.5:3b của AI Service SmartSchedule.

Đầu ra (cùng thư mục với script, đổi bằng --out-dir):
  - train_smartschedule.jsonl : >= 300 hội thoại ChatML {"messages": [system, user, assistant]}.
  - eval_realworld.json       : 25 ca chat đời thực mới, cùng format samples/vn_dataset.json.

Nguyên tắc để dữ liệu train khớp 100% lúc suy luận:
  * `system`  = `llm_client.SYSTEM_PROMPT` (import trực tiếp, không chép lại).
  * `user`    = đúng chuỗi mà `llm_client.analyze_with_ollama` gửi đi: script gọi chính hàm này
                với `_post_chat_completions` bị chặn để bắt `messages` thật, nên prompt đi qua
                `context_builder.build_context` (lọc nhiễu, teencode, gợi ý thời gian, Short-ID Mxx).
  * `assistant` = JSON gold, được đưa ngược qua `llm_client._parse_llm_payload`
                (AnalyzeResult strict + validate_pair) trước khi ghi file.
  * Gold KHÔNG lấy từ parser của context_builder: nó sinh từ cấu trúc kịch bản (ngày, giờ chọn
    trước), nên không bao giờ bịa ngày/giờ, và leadMinutes chỉ có khi hội thoại nêu rõ.
  * Không đụng tới samples/vn_dataset.json ngoài việc đọc để kiểm tra không trùng lặp.

Chạy:
    python build_dataset.py                      # build + validate
    python build_dataset.py --validate-only      # chỉ kiểm tra lại file đã ghi
    python build_dataset.py --ai-dir <thư mục chứa llm_client.py>   # nếu script nằm ngoài services/ai
"""
from __future__ import annotations

import argparse
import collections
import json
import random
import re
import sys
import unicodedata
import uuid
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any, Optional
from zoneinfo import ZoneInfo

HERE = Path(__file__).resolve().parent
TZ_NAME = "Asia/Ho_Chi_Minh"
TZ = ZoneInfo(TZ_NAME)
SEED = 20261215
GROUP_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
TITLE = "Họp nhóm"  # quy ước title của toàn bộ vn_dataset.json và ví dụ trong SYSTEM_PROMPT

# --------------------------------------------------------------------------------------
# Nạp module của AI Service (được gán trong load_ai_modules)
# --------------------------------------------------------------------------------------
llm_client: Any = None
context_builder: Any = None
schemas: Any = None


def load_ai_modules(ai_dir: Path) -> None:
    global llm_client, context_builder, schemas
    if not (ai_dir / "llm_client.py").exists():
        raise SystemExit(
            f"Không thấy llm_client.py trong {ai_dir}. Dùng --ai-dir trỏ tới thư mục services/ai "
            "của bản Hybrid (branch feat/ai-hybrid-ollama)."
        )
    sys.path.insert(0, str(ai_dir))
    import context_builder as cb  # noqa: WPS433
    import llm_client as lc
    import schemas as sc

    llm_client, context_builder, schemas = lc, cb, sc


# --------------------------------------------------------------------------------------
# Lịch & thời gian
# --------------------------------------------------------------------------------------
def monday(d: date) -> date:
    return d - timedelta(days=d.weekday())


def wd_name(d: date) -> str:
    return "chủ nhật" if d.weekday() == 6 else f"thứ {d.weekday() + 2}"


def hhmm(h: int, m: int) -> str:
    return f"{h}h" if m == 0 else f"{h}h{m:02d}"


def h12(h: int) -> int:
    return h - 12 if h > 12 else h


def period_of(h: int) -> str:
    if h <= 10:
        return "sáng"
    if h <= 12:
        return "trưa"
    if h <= 17:
        return "chiều"
    return "tối"


def iso(d: date, h: int, m: int) -> str:
    return datetime(d.year, d.month, d.day, h, m, tzinfo=TZ).isoformat()


HOURS = [7, 8, 8, 9, 9, 9, 10, 10, 11, 13, 14, 14, 15, 15, 16, 16, 17, 18, 19, 19, 20, 20, 20, 21]


def pick_time(rng: random.Random) -> tuple[int, int]:
    return rng.choice(HOURS), rng.choices([0, 30, 15, 45], [60, 25, 7, 8])[0]


def render_time(rng: random.Random, h: int, m: int, mode: str) -> str:
    p, hh, mm = period_of(h), h12(h), f"{m:02d}"
    if mode == "bare12":
        return hhmm(hh, m)
    if mode == "t24":
        return f"{h}:{mm}" if rng.random() < 0.2 else hhmm(h, m)
    r = rng.random()  # "tper": giờ 12h kèm buổi đứng sau
    if m == 0 and r < 0.3:
        return f"{hh} giờ {p}"
    if m == 30 and r < 0.12:
        return f"{hh}h rưỡi {p}"
    return f"{hhmm(hh, m)} {p}"


class When:
    """Một mốc thời gian gold + các cách diễn đạt tiếng Việt của nó theo `ref_dt`."""

    def __init__(
        self,
        rng: random.Random,
        ref_dt: datetime,
        hour: Optional[int] = None,
        minute: Optional[int] = None,
        d: Optional[date] = None,
    ) -> None:
        self.ref_dt = ref_dt
        ref = ref_dt.date()
        if hour is None:
            hour, minute = pick_time(rng)
        self.h, self.m = hour, minute or 0
        if d is None:
            kind = rng.choice(["mai"] * 22 + ["kia"] * 8 + ["nay"] * 8 + ["week"] * 32 + ["exp"] * 30)
            if kind == "nay" and self.h < ref_dt.hour + 2:
                kind = "mai"
            d = {
                "mai": ref + timedelta(days=1),
                "kia": ref + timedelta(days=2),
                "nay": ref,
                "week": ref + timedelta(days=rng.randint(3, 13)),
                "exp": ref + timedelta(days=rng.randint(2, 45)),
            }[kind]
            if kind == "exp":
                self.force_explicit = True
            else:
                self.force_explicit = False
        else:
            self.force_explicit = False
        self.d = d
        self._build_forms(rng)

    def _build_forms(self, rng: random.Random) -> None:
        ref, d = self.ref_dt.date(), self.d
        delta = (d - ref).days
        explicit = [f"ngày {d.day}/{d.month}", f"{d.day}/{d.month}", f"ngày {d.day:02d}/{d.month:02d}",
                    f"ngày {d.day}/{d.month}/{d.year}"]
        self.kind = "explicit"
        self.rels = explicit
        self.canon = f"ngày {d.day}/{d.month}"
        if self.force_explicit and delta > 2:
            return
        if delta == 0:
            self.kind, self.rels, self.canon = "nay", ["hôm nay"], "hôm nay"
        elif delta == 1:
            self.kind, self.rels, self.canon = "mai", ["mai", "ngày mai"], "ngày mai"
        elif delta == 2:
            self.kind, self.rels, self.canon = "kia", ["ngày kia", "mốt"], "ngày kia"
        elif 3 <= delta <= 13 and monday(d) in (monday(ref), monday(ref) + timedelta(days=7)):
            name = wd_name(d)
            if monday(d) == monday(ref):
                mods = ["tuần này"]
                nearest = (d.weekday() - ref.weekday()) % 7 or 7
                if delta == nearest:
                    mods.append("")
                self.canon = f"{name} tuần này"
            else:
                mods = ["tuần sau", "tuần tới"]
                self.canon = f"{name} tuần sau"
            self.kind = "weekday"
            self.rels = [f"{name} {mod}".strip() for mod in mods]

    def d_with_period(self, rng: random.Random, p: str) -> str:
        if self.kind == "nay":
            return f"{p} nay"
        if self.kind == "mai":
            return f"{p} mai"
        return f"{p} {rng.choice(self.rels)}"

    def canon_with_period(self, p: Optional[str]) -> str:
        if not p:
            return self.canon
        if self.kind == "nay":
            return f"{p} nay"
        if self.kind == "mai":
            return f"{p} mai"
        return f"{p} {self.canon}"

    def render(self, rng: random.Random, allow_period: bool = True) -> tuple[str, str]:
        """Trả (D, T): cụm ngày (có thể kèm buổi) và cụm giờ, luôn nhất quán với gold."""
        mode = rng.choices(["bare12", "t24", "tper"], [35, 35, 30] if allow_period else [0, 55, 45])[0]
        if mode == "bare12":
            return self.d_with_period(rng, period_of(self.h)), render_time(rng, self.h, self.m, "bare12")
        return rng.choice(self.rels), render_time(rng, self.h, self.m, mode)

    def time_only(self, rng: random.Random) -> str:
        return render_time(rng, self.h, self.m, rng.choice(["t24", "tper"]))

    def date_only(self, rng: random.Random) -> str:
        return rng.choice(self.rels)

    @property
    def q_time(self) -> str:
        return hhmm(self.h, self.m)

    @property
    def starts_at(self) -> str:
        return iso(self.d, self.h, self.m)


# --------------------------------------------------------------------------------------
# Kho câu
# --------------------------------------------------------------------------------------
LOCATIONS = [
    ("phòng B204", "ở"), ("phòng A3.12", "tại"), ("phòng C101", "ở"), ("phòng lab 2", "ở"),
    ("phòng họp tầng 3", "ở"), ("sảnh tầng 1", "ở"), ("thư viện", "ở"), ("văn phòng khoa", "tại"),
    ("Zoom", "qua"), ("Google Meet", "trên"), ("Microsoft Teams", "bằng"), ("Zoom", "trên"),
    ("Google Meet", "qua"),
]

NOISE = [
    "haha", "ủa vậy hả", "ai có sạc dự phòng cho mượn xíu", "mệt quá trời", "đói quá ai ăn gì chưa",
    "nay trời lạnh dữ", "mình vừa nộp bài môn Giải tích xong", "ai biết thầy trả điểm chưa",
    "gửi link slide vào nhóm giúp mình với", "file báo cáo bản mới mình đẩy lên Drive rồi nha",
    "Nam đâu rồi mn", "wifi ký túc xá lag quá", "hôm qua xem trận Việt Nam chưa",
    "ai có tài liệu chương 3 không", "hihi", "mai mưa nữa là xỉu", "mình vừa sửa xong phần backend",
    "ai review giúp mình PR với", "mình đang ở thư viện", "nhóm mình còn thiếu phần slide kết luận nhỉ",
    "thầy gửi mail rồi đó mn check đi", "tối nay mình đi ăn lẩu không?", "ai biết quán trà sữa nào ngon gần trường không",
    "cảm ơn nha", "lo quá trời", "đề thi năm ngoái khó dữ", "ai mang laptop sạc dư không",
]
DISTRACTORS = [
    "mai deadline môn Mạng máy tính lúc 23h59 nha mn", "tối nay 9h mình có ca làm thêm nên on muộn",
    "T6 tuần này thi giữa kỳ 7h30 sáng rồi huhu", "sáng mai 6h mình bay vào Sài Gòn",
    "chủ nhật này sinh nhật bạn mình 5h chiều", "hạn nộp học phí 20/12 đó mn",
]
TRIGGERS = [
    "@ai tạo lịch giúp nhóm", "@AI tạo lịch giúp", "@ai lên lịch giúp mình", "@ai chốt lịch giúp nhóm",
    "@ai đặt lịch họp giúp", "@ai tạo lịch họp", "@AI lên lịch giúp nhóm với",
]
TRIGGERS_NEUTRAL = ["@ai xem giúp nhóm", "@ai kiểm tra giúp", "@AI xem giúp nhóm có lịch nào chưa", "@ai kiểm tra lịch giúp nhóm"]
CONF_BARE = [
    "ok chốt", "Ok", "chốt nhé", "Ừ được", "đồng ý", "oke", "okie chốt nha", "ok luôn", "nhất trí",
    "chốt luôn nha", "ok nha", "oki", "Ok vậy nha", "được đó",
]
P_FULL = [
    "{D} {T} họp nhóm {L} nhé", "Họp nhóm {D} lúc {T} {L} nha mọi người", "Mọi người ơi {D} {T} họp {L} được không?",
    "{D} mình họp đồ án lúc {T} {L} nhé", "Đề xuất họp {D} {T} {L}", "Hay {D} {T} họp {L} đi cả nhà",
    "{D} lúc {T} họp bàn phần báo cáo {L} nha", "họp {L} {D} {T} ok không mọi người?",
    "Ê {D} {T} họp nhóm {L} nha, ai rảnh không?",
]
P_DATE = ["{D} họp nhóm nhé {L}", "Họp nhóm {D} nha mọi người {L}", "{D} mình họp đồ án đi {L}", "{D} ai rảnh họp không? {L}"]
P_TIME = ["Họp nhóm lúc {T} nhé {L}", "Mình họp {T} {L} nha mn", "Họp lúc {T} {L} được không?", "Họp {T} {L} nhé cả nhà"]
T_ONLY = ["{T} nhé", "{T} đi mọi người", "giờ thì {T} nha", "lúc {T} nha", "{T} ok không?", "mình thấy {T} ổn"]
CONF_RESTATE = ["ok {D} {T} {L} nha", "Chốt {D} {T} {L} nhé", "ừ vậy {D} {T} {L} nha cả nhà", "đồng ý, {D} {T} {L}"]
CONF_RESTATE_T = ["ok {T} nha", "chốt {T} nhé", "ừ {T} cũng được", "vậy thống nhất chốt lại {T} nhé", "ok {T} nha mn"]
CHANGE = [
    "Khoan, {T1} mình bận, {T2} được không?", "{T1} hơi sớm, đổi sang {T2} được không?",
    "Dời qua {T2} đi, {T1} mình kẹt", "Chuyển {T2} nha, {T1} mình có lịch học", "ê {T1} không ổn, lùi {T2} được không?",
    "Hay đổi sang {T2} đi mọi người, {T1} nhiều người bận",
]
OBJECTION_ONLY = ["Khoan, {T1} mình kẹt rồi", "{T1} mình không đi được", "Ê {T1} mình bận lắm", "{T1} mình có lớp mất rồi"]
OTHER_TIME = ["Mình chỉ rảnh {T2} thôi", "{T2} mình mới rảnh", "Mình họp được lúc {T2} à", "Mình rảnh {T2} thôi nha"]
HAY = ["Hay {T3} đi", "{T3} thì sao mọi người?", "Mình thấy {T3} ổn hơn"]
DATE_CHANGE = ["{D1} mình bận, dời sang {D2} được không?", "Đổi qua {D2} được không?", "Chuyển sang {D2} nha, {D1} mình kẹt"]
VAGUE_DATES = [
    ("cuối tuần", "vào thứ 7 hay chủ nhật cuối tuần"), ("tuần sau", "vào ngày nào trong tuần sau"),
    ("tuần này", "vào ngày nào trong tuần này"), ("mấy bữa nữa", "vào ngày nào"),
    ("hôm nào đó trong tuần", "vào ngày nào"),
]
LEADS = {
    5: ["nhắc trước 5 phút"], 10: ["nhắc trước 10 phút", "nhắc trước 10p"],
    15: ["nhắc trước 15 phút", "nhắc trước 15p", "nhắc trước 15 phút nhé"],
    30: ["nhắc trước 30 phút", "nhắc trc 30p", "nhắc trước 30 phút nha"],
    45: ["nhắc trước 45 phút"], 60: ["nhắc trước 1 giờ", "nhắc trước 1 tiếng", "nhắc trước 60 phút"],
    120: ["nhắc trước 2 tiếng", "nhắc trước 2 giờ"],
}
NEGATIONS = [
    "Chưa chốt đâu, để tối bàn tiếp", "Khoan chưa chốt nha, để hỏi thầy đã", "chưa chốt lịch họp đâu nhé",
    "Không chốt nhé mọi người, để xem lịch đã", "Chưa chốt {T} đâu nha, còn chờ thầy",
]
WORK_TALK = [
    "Biên bản họp lần trước mình gửi vào Drive rồi nha", "Ai có note buổi họp hôm trước cho mình xin với",
    "Slide họp lần trước còn thiếu phần kết luận", "mình sẽ bổ sung phần kết luận sớm", "Cảm ơn bạn nha",
    "Mình đọc biên bản rồi, ổn cả", "Phần phân công mình ghi trong file Excel đó",
]
CANCELS = [
    ("Tuần này khỏi họp nha mọi người, thầy bận rồi", "ok để khi nào thầy rảnh rồi tính"),
    ("Buổi họp nhóm tuần này hủy nhé, mình báo thầy rồi", "ừ vậy hủy đi"),
    ("Thôi khỏi họp tuần này, để tuần sau tính", "ok bạn"),
]
TEEN_RULES = [
    (r"\bkhông\b", "ko"), (r"\bđược\b", "đc"), (r"\bmọi người\b", "mn"), (r"\bthứ ([2-7])\b", r"t\1"),
    (r"\bchủ nhật\b", "cn"), (r"\btrước\b", "trc"), (r"\bGoogle Meet\b", "gg meet"),
    (r"\bMicrosoft Teams\b", "ms teams"), (r"\bhôm nay\b", "hnay"), (r"\bnhé\b", "nhe"), (r"\brồi\b", "r"),
    (r"\bphút\b", "ph"), (r"\bvậy\b", "v"),
]


def tidy(s: str) -> str:
    s = re.sub(r"\s+", " ", s).strip()
    s = re.sub(r"\s+([,.?!])", r"\1", s)
    s = re.sub(r",\s*,", ",", s)
    return s.strip(" ,")


def fill(rng: random.Random, tpl: str, **kw: str) -> str:
    out = tpl
    for key in ("D", "T", "L", "T1", "T2", "T3", "D1", "D2"):
        out = out.replace("{" + key + "}", kw.get(key, ""))
    return tidy(out)


def strip_accents(s: str) -> str:
    s = s.replace("đ", "d").replace("Đ", "D")
    return "".join(c for c in unicodedata.normalize("NFD", s) if unicodedata.category(c) != "Mn")


def style_text(rng: random.Random, text: str, style: str) -> str:
    if style in ("teen", "teen+unaccent"):
        for pat, rep in TEEN_RULES:
            if rng.random() < 0.6:
                text = re.sub(pat, rep, text, flags=re.IGNORECASE)
    if style in ("unaccent", "teen+unaccent"):
        text = strip_accents(text)
    if not text.startswith("@") and rng.random() < 0.3:
        text = text[:1].lower() + text[1:]
    return text


def loc_parts(rng: random.Random) -> tuple[str, str, str]:
    name, prep = rng.choice(LOCATIONS)
    return name, f"{prep} {name}", ("qua " if name in ("Zoom", "Google Meet", "Microsoft Teams") else "tại ") + name


# --------------------------------------------------------------------------------------
# Kịch bản
# --------------------------------------------------------------------------------------
@dataclass
class Scn:
    tag: str
    outcome: str
    body: list[tuple[str, frozenset]]
    trigger: str
    ref: datetime
    evidence: list[int]
    when: Optional[When] = None
    lead: Optional[int] = None
    location: Optional[str] = None
    question: Optional[str] = None


def msg(text: str, *facts: str) -> tuple[str, frozenset]:
    return text, frozenset(facts)


def sources(body: list[tuple[str, frozenset]], conf: Optional[int], wanted: tuple[str, ...]) -> list[int]:
    ev = set() if conf is None else {conf}
    for f in wanted:
        idx = [i for i, (_, fs) in enumerate(body) if f in fs]
        if idx:
            ev.add(idx[-1])
    return sorted(ev)


def lead_choice(rng: random.Random, p: float) -> tuple[Optional[int], str]:
    if rng.random() >= p:
        return None, ""
    minutes = rng.choice(list(LEADS))
    return minutes, rng.choice(LEADS[minutes])


def add_lead(text: str, phrase: str) -> str:
    return tidy(f"{text}, {phrase}") if phrase else text


def make_trigger(rng: random.Random, lead_where: str, lead_phrase: str) -> str:
    base = rng.choice(TRIGGERS)
    return add_lead(base, lead_phrase) if lead_where == "T" else base


def scheduled_common(rng, ref, w, body, conf, lead, lead_where, lead_phrase, loc, trigger, tag):
    wanted = ("date", "time", "loc", "lead")
    return Scn(tag, "scheduled", body, trigger, ref, sources(body, conf, wanted), w, lead, loc)


def sc_simple(rng, ref, tag="sched_simple"):
    w = When(rng, ref)
    D, T = w.render(rng)
    loc, lead = None, None
    lead, lead_phrase = lead_choice(rng, 0.35)
    lead_where = rng.choice("PCT") if lead else ""
    facts = {"date", "time"}
    Ltxt, split_loc = "", None
    if rng.random() < 0.5:
        loc, Ltxt, _ = loc_parts(rng)
        if rng.random() < 0.25:
            split_loc, Ltxt = Ltxt, ""
        else:
            facts.add("loc")
    P = fill(rng, rng.choice(P_FULL), D=D, T=T, L=Ltxt)
    if lead_where == "P":
        P, facts = add_lead(P, lead_phrase), facts | {"lead"}
    body = [msg(P, *facts)]
    if split_loc:
        body.append(msg(rng.choice(["Họp {L} nha", "Địa điểm {L} nhé", "{L} nha mọi người"]).replace("{L}", split_loc), "loc"))
    C = rng.choice(CONF_BARE)
    cf = set()
    if lead_where == "C":
        C, cf = add_lead(C, lead_phrase), {"lead"}
    body.append(msg(C, *cf))
    trigger = make_trigger(rng, lead_where, lead_phrase)
    return scheduled_common(rng, ref, w, body, len(body) - 1, lead, lead_where, lead_phrase, loc, trigger, tag)


def sc_selfcontained(rng, ref):
    w = When(rng, ref)
    D, T = w.render(rng)
    loc, Ltxt = (None, "")
    if rng.random() < 0.5:
        loc, Ltxt, _ = loc_parts(rng)
    facts = {"date", "time"} | ({"loc"} if loc else set())
    lead, lead_phrase = lead_choice(rng, 0.3)
    text = fill(rng, rng.choice(["Chốt nhé: {D} {T} họp {L}", "Mình chốt {D} lúc {T} {L} nha", "Chốt họp {D} {T} {L} nhé mọi người"]), D=D, T=T, L=Ltxt)
    if lead:
        text, facts = add_lead(text, lead_phrase), facts | {"lead"}
    body = [msg(text, *facts)]
    conf = 0
    if rng.random() < 0.5:
        body.append(msg(rng.choice(CONF_BARE)))
        conf = 1
    return scheduled_common(rng, ref, w, body, conf, lead, "P", lead_phrase, loc, rng.choice(TRIGGERS), "sched_selfcontained")


def two_times(rng, w: When) -> tuple[int, int]:
    while True:
        h2, m2 = pick_time(rng)
        if abs((h2 * 60 + m2) - (w.h * 60 + w.m)) >= 60 and (h2, m2) != (w.h, w.m):
            return h2, m2


def new_time_text(rng, w_old: "When", w_new: "When") -> str:
    """Giờ mới khác nửa ngày với giờ cũ thì BẮT BUỘC ghi buổi, nếu không "9h30" sau "9h45 tối" bị mơ hồ."""
    if (w_old.h >= 13) != (w_new.h >= 13) and w_new.h <= 12:
        return render_time(rng, w_new.h, w_new.m, "tper")
    return w_new.time_only(rng)


def sc_change(rng, ref, tag="sched_change"):
    w1 = When(rng, ref)
    h2, m2 = two_times(rng, w1)
    w2 = When(rng, ref, hour=h2, minute=m2, d=w1.d)
    D = w1.date_only(rng)
    T1, T2 = w1.time_only(rng), new_time_text(rng, w1, w2)
    loc, Ltxt = None, ""
    if rng.random() < 0.5:
        loc, Ltxt, _ = loc_parts(rng)
    lead, lead_phrase = lead_choice(rng, 0.3)
    lead_where = rng.choice("PCT") if lead else ""
    pf = {"date"} | ({"loc"} if loc else set())
    P = fill(rng, rng.choice(P_FULL), D=D, T=T1, L=Ltxt)
    if lead_where == "P":
        P, pf = add_lead(P, lead_phrase), pf | {"lead"}
    body = [msg(P, *pf), msg(fill(rng, rng.choice(CHANGE), T1=T1, T2=T2), "time")]
    if rng.random() < 0.55:
        C, cf = rng.choice(CONF_BARE), set()
    else:
        C, cf = fill(rng, rng.choice(CONF_RESTATE_T), T=T2), {"time"}
    if lead_where == "C":
        C, cf = add_lead(C, lead_phrase), cf | {"lead"}
    body.append(msg(C, *cf))
    return scheduled_common(rng, ref, w2, body, 2, lead, lead_where, lead_phrase, loc, make_trigger(rng, lead_where, lead_phrase), tag)


def sc_split(rng, ref, tag="sched_split"):
    w = When(rng, ref)
    D, T = w.render(rng)
    loc, Ltxt = None, ""
    if rng.random() < 0.4:
        loc, Ltxt, _ = loc_parts(rng)
    lead, lead_phrase = lead_choice(rng, 0.3)
    lead_where = rng.choice("PCT") if lead else ""
    f1 = {"date"} | ({"loc"} if loc else set())
    m1 = fill(rng, rng.choice(P_DATE), D=D, L=Ltxt)
    if lead_where == "P":
        m1, f1 = add_lead(m1, lead_phrase), f1 | {"lead"}
    C, cf = rng.choice(CONF_BARE), set()
    if lead_where == "C":
        C, cf = add_lead(C, lead_phrase), {"lead"}
    body = [msg(m1, *f1), msg(fill(rng, rng.choice(T_ONLY), T=T), "time"), msg(C, *cf)]
    return scheduled_common(rng, ref, w, body, 2, lead, lead_where, lead_phrase, loc, make_trigger(rng, lead_where, lead_phrase), tag)


def sc_reconfirm(rng, ref, tag="sched_reconfirm"):
    w1 = When(rng, ref)
    h2, m2 = two_times(rng, w1)
    w2 = When(rng, ref, hour=h2, minute=m2, d=w1.d)
    D, T1, T2 = w1.date_only(rng), w1.time_only(rng), new_time_text(rng, w1, w2)
    loc, Ltxt = None, ""
    if rng.random() < 0.4:
        loc, Ltxt, _ = loc_parts(rng)
    P = fill(rng, rng.choice(P_FULL), D=D, T=T1, L=Ltxt)
    body = [msg(P, "date", *(["loc"] if loc else [])), msg(rng.choice(["ok chốt", "Chốt nha", "chốt luôn"])),
            msg(fill(rng, rng.choice(CHANGE), T1=T1, T2=T2), "time")]
    if rng.random() < 0.75:
        body.append(msg(fill(rng, rng.choice(CONF_RESTATE_T), T=T2), "time"))
    else:
        body.append(msg(rng.choice(CONF_BARE)))
    return scheduled_common(rng, ref, w2, body, len(body) - 1, None, "", "", loc, rng.choice(TRIGGERS), tag)


def sc_restate(rng, ref, tag="sched_restate"):
    w = When(rng, ref)
    D, T = w.render(rng)
    loc, Ltxt = None, ""
    if rng.random() < 0.5:
        loc, Ltxt, _ = loc_parts(rng)
    pf = {"date", "time"} | ({"loc"} if loc else set())
    P = fill(rng, rng.choice(P_FULL[2:3] + P_FULL[7:8] + P_FULL[3:4]), D=D, T=T, L=Ltxt)
    D2, T2 = (D, T)
    C = fill(rng, rng.choice(CONF_RESTATE), D=D2, T=T2, L="")
    return scheduled_common(rng, ref, w, [msg(P, *pf), msg(C, "date", "time")], 1, None, "", "", loc, rng.choice(TRIGGERS), tag)


def mc_missing_date(rng, ref, tag="missing_date"):
    w = When(rng, ref)
    T = w.time_only(rng)
    Ltxt = ""
    facts = {"time"}
    if rng.random() < 0.35:
        _, Ltxt, _ = loc_parts(rng)
        facts.add("loc")
    if tag == "missing_date_vague":
        vague, vq = rng.choice(VAGUE_DATES)
        P = tidy(f"Họp {vague} lúc {T} {Ltxt} nhé")
        q = f"Nhóm định họp lúc {w.q_time} {vq}?"
    else:
        P = fill(rng, rng.choice(P_TIME), T=T, L=Ltxt)
        q = f"Nhóm định họp lúc {w.q_time} vào ngày nào?"
    body = [msg(P, *facts), msg(rng.choice(CONF_BARE))]
    return Scn(tag, "needs_clarification", body, rng.choice(TRIGGERS), ref, [0], w, question=q)


def mc_missing_time(rng, ref):
    w = When(rng, ref, hour=rng.choice(HOURS), minute=0)
    # Bẫy kinh điển: chỉ nêu buổi ("tối mai") chứ không có giờ cụ thể.
    p = rng.choice(["sáng", "chiều", "tối"]) if rng.random() < 0.4 else None
    D = w.d_with_period(rng, p) if p else w.date_only(rng)
    canon = w.canon_with_period(p)
    name, Ltxt, qloc = None, "", ""
    if rng.random() < 0.4:
        name, Ltxt, qloc = loc_parts(rng)
    P = fill(rng, rng.choice(P_DATE), D=D, L=Ltxt)
    q = tidy(f"Nhóm định họp {canon} {qloc} lúc mấy giờ?")
    body = [msg(P, "date"), msg(rng.choice(CONF_BARE))]
    return Scn("missing_time", "needs_clarification", body, rng.choice(TRIGGERS), ref, [0], w, question=q)


def mc_missing_both(rng, ref):
    a = rng.choice(["Mọi người ơi mình họp nhóm đi", "Vậy mình họp nhé", "Chốt họp nhé mọi người", "họp nhóm thôi mn"])
    body = [msg(a), msg(rng.choice(["ok chốt luôn", "ừ chốt", "ok", "đồng ý chốt"]))]
    return Scn("missing_both", "needs_clarification", body, rng.choice(TRIGGERS), ref, [1],
               question="Nhóm định họp vào ngày nào và lúc mấy giờ?")


def mc_vague_time(rng, ref):
    w = When(rng, ref)
    T1, D = w.time_only(rng), w.date_only(rng)
    p2 = rng.choice([p for p in ("sáng", "chiều", "tối") if p != period_of(w.h)])
    P = fill(rng, rng.choice(P_FULL), D=D, T=T1, L="")
    X = fill(rng, rng.choice(["Khoan {T1} mình bận, dời qua buổi {p2} đi", "{T1} sớm quá, để buổi {p2} đi"]).replace("{p2}", p2), T1=T1)
    body = [msg(P, "date"), msg(X), msg(rng.choice(CONF_BARE))]
    return Scn("missing_vague_time", "needs_clarification", body, rng.choice(TRIGGERS), ref, [0, 1], w,
               question=f"Nhóm họp {w.canon} buổi {p2} lúc mấy giờ?")


def kc(rng, ref, tag):
    w1 = When(rng, ref)
    h2, m2 = two_times(rng, w1)
    w2 = When(rng, ref, hour=h2, minute=m2, d=w1.d)
    D, T1, T2 = w1.date_only(rng), w1.time_only(rng), new_time_text(rng, w1, w2)
    P = fill(rng, rng.choice(P_FULL), D=D, T=T1, L="")
    q12 = f"Nhóm chọn họp lúc {w1.q_time} hay {w2.q_time} {w1.canon}?"
    trig = rng.choice(TRIGGERS + TRIGGERS_NEUTRAL + ["@ai nhóm họp lúc nào?"])
    if tag == "conf_time":
        body = [msg(P), msg(fill(rng, rng.choice(CHANGE), T1=T1, T2=T2))]
        return Scn(tag, "needs_clarification", body, trig, ref, [0, 1], w1, question=q12)
    if tag == "conf_after_chot":
        body = [msg(P), msg(rng.choice(["chốt luôn", "ok chốt", "Chốt nha"])), msg(fill(rng, rng.choice(CHANGE), T1=T1, T2=T2))]
        return Scn(tag, "needs_clarification", body, trig, ref, [0, 2], w1, question=q12)
    if tag == "conf_two_people":
        body = [msg(P), msg(fill(rng, rng.choice(OTHER_TIME), T2=T2))]
        return Scn(tag, "needs_clarification", body, trig, ref, [0, 1], w1, question=q12)
    if tag == "conf_three_way":
        while True:
            h3, m3 = pick_time(rng)
            if all(abs((h3 * 60 + m3) - x) >= 60 for x in (w1.h * 60 + w1.m, h2 * 60 + m2)):
                break
        w3 = When(rng, ref, hour=h3, minute=m3, d=w1.d)
        body = [msg(P), msg(fill(rng, rng.choice(OTHER_TIME), T2=T2)), msg(fill(rng, rng.choice(HAY), T3=w3.time_only(rng)))]
        return Scn(tag, "needs_clarification", body, trig, ref, [0, 1, 2], w1,
                   question=f"Nhóm chọn họp lúc {w1.q_time}, {w2.q_time} hay {w3.q_time} {w1.canon}?")
    if tag == "conf_no_alternative":
        body = [msg(P), msg(fill(rng, rng.choice(OBJECTION_ONLY), T1=T1))]
        return Scn(tag, "needs_clarification", body, trig, ref, [0, 1], w1,
                   question=f"Nhóm họp {w1.canon} lúc mấy giờ, vì {w1.q_time} có người bận?")
    raise ValueError(tag)


def kc_date(rng, ref):
    w1 = When(rng, ref)
    for _ in range(50):
        d2 = w1.d + timedelta(days=rng.randint(1, 3))
        w2 = When(rng, ref, hour=w1.h, minute=w1.m, d=d2)
        if w2.d != w1.d:
            break
    D1, T = w1.date_only(rng), w1.time_only(rng)
    P = fill(rng, rng.choice(P_FULL), D=D1, T=T, L="")
    body = [msg(P), msg(fill(rng, rng.choice(DATE_CHANGE), D1=D1, D2=w2.date_only(rng)))]
    return Scn("conf_date", "needs_clarification", body, rng.choice(TRIGGERS + TRIGGERS_NEUTRAL), ref, [0, 1], w1,
               question=f"Nhóm chọn họp lúc {w1.q_time} {w1.canon} hay {w2.canon}?")


def na_chitchat(rng, ref):
    body = [msg(t) for t in rng.sample(NOISE, rng.randint(2, 5))]
    return Scn("na_chitchat", "no_action", body, rng.choice(TRIGGERS_NEUTRAL), ref, [])


def na_negation(rng, ref):
    w = When(rng, ref)
    D, T = w.render(rng)
    P = fill(rng, rng.choice(P_FULL[2:3] + P_FULL[7:8]), D=D, T=T, L="")
    neg = fill(rng, rng.choice(NEGATIONS), T=T if rng.random() < 0.5 else "")
    if "{T}" in neg:
        neg = "chưa chốt đâu nha"
    return Scn("na_negation", "no_action", [msg(P), msg(neg)], rng.choice(TRIGGERS_NEUTRAL), ref, [], w)


def na_worktalk(rng, ref):
    body = [msg(t) for t in rng.sample(WORK_TALK, rng.randint(2, 3))]
    return Scn("na_worktalk", "no_action", body, rng.choice(TRIGGERS_NEUTRAL), ref, [])


def na_cancel(rng, ref):
    a, b = rng.choice(CANCELS)
    return Scn("na_cancel", "no_action", [msg(a), msg(b)], rng.choice(TRIGGERS_NEUTRAL), ref, [])


PLAN: list[tuple[str, int, Any]] = [
    ("sched_simple", 34, sc_simple), ("sched_selfcontained", 16, sc_selfcontained), ("sched_change", 36, sc_change),
    ("sched_split", 20, sc_split), ("sched_reconfirm", 16, sc_reconfirm), ("sched_restate", 16, sc_restate),
    ("sched_noisy", 32, None),
    ("missing_date", 52, mc_missing_date), ("missing_date_vague", 10, lambda r, f: mc_missing_date(r, f, "missing_date_vague")),
    ("missing_time", 62, mc_missing_time), ("missing_both", 8, mc_missing_both), ("missing_vague_time", 8, mc_vague_time),
    ("conf_time", 9, lambda r, f: kc(r, f, "conf_time")), ("conf_after_chot", 6, lambda r, f: kc(r, f, "conf_after_chot")),
    ("conf_date", 5, kc_date), ("conf_two_people", 4, lambda r, f: kc(r, f, "conf_two_people")),
    ("conf_three_way", 2, lambda r, f: kc(r, f, "conf_three_way")), ("conf_no_alternative", 4, lambda r, f: kc(r, f, "conf_no_alternative")),
    ("na_chitchat", 14, na_chitchat), ("na_negation", 12, na_negation), ("na_worktalk", 8, na_worktalk), ("na_cancel", 6, na_cancel),
]
NOISY_BASES = [sc_simple, sc_change, sc_split, sc_reconfirm, sc_restate]


def make_ref(rng: random.Random) -> datetime:
    d = date(2026, 12, 2) + timedelta(days=rng.randint(0, 80))
    return datetime(d.year, d.month, d.day, rng.randint(7, 21), rng.choice([0, 5, 12, 20, 33, 47]), tzinfo=TZ)


# --------------------------------------------------------------------------------------
# Lắp ráp mẫu: Scn -> AnalyzeRequest -> prompt thật -> assistant JSON
# --------------------------------------------------------------------------------------
def pick_style(rng: random.Random) -> str:
    return rng.choices(["standard", "teen", "unaccent", "teen+unaccent"], [55, 25, 10, 10])[0]


def build_texts(rng: random.Random, scn: Scn, noisy: bool) -> tuple[list[str], list[int], str, str]:
    style = pick_style(rng)
    items: list[tuple[str, Optional[int]]] = [(t, i) for i, (t, _) in enumerate(scn.body)]
    k = rng.randint(4, 8) if noisy else (rng.randint(1, 4) if rng.random() < 0.4 else 0)
    extras = [(t, None) for t in rng.sample(NOISE, min(k, len(NOISE)))]
    if k and rng.random() < (0.7 if noisy else 0.25):
        extras.append((rng.choice(DISTRACTORS), None))
    for extra in extras:
        items.insert(rng.randint(0, len(items)), extra)
    texts = [style_text(rng, t, style) for t, _ in items] + [style_text(rng, scn.trigger, style)]
    remap = {orig: pos for pos, (_, orig) in enumerate(items) if orig is not None}
    return texts, [remap[i] for i in scn.evidence], style, scn.trigger


def uuid_for(rng: random.Random) -> uuid.UUID:
    return uuid.UUID(int=rng.getrandbits(128), version=4)


def capture_prompt(request, ctx, assistant_json: str) -> list[dict[str, str]]:
    """Gọi `analyze_with_ollama` thật nhưng chặn HTTP để bắt đúng messages gửi tới Ollama."""
    captured: list[list[dict[str, str]]] = []

    def fake_post(config, messages):  # noqa: ANN001
        captured.append(messages)
        return {"choices": [{"message": {"content": assistant_json}}]}

    original = llm_client._post_chat_completions
    llm_client._post_chat_completions = fake_post
    try:
        llm_client.analyze_with_ollama(request, context=ctx, config=llm_client.OllamaConfig())
    finally:
        llm_client._post_chat_completions = original
    return captured[0]


def gold_json(outcome: str, short_ids: list[str], scn: Scn) -> dict[str, Any]:
    if outcome == "scheduled":
        w = scn.when
        reminder = {"title": TITLE, "startsAt": w.starts_at, "timezone": TZ_NAME, "leadMinutes": scn.lead,
                    "location": scn.location}
        return {"outcome": outcome, "evidenceShortIds": short_ids, "reminder": reminder, "question": None}
    if outcome == "needs_clarification":
        return {"outcome": outcome, "evidenceShortIds": short_ids, "reminder": None, "question": scn.question}
    return {"outcome": outcome, "evidenceShortIds": [], "reminder": None, "question": None}


def dump(obj: dict[str, Any]) -> str:
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":"))


def norm_text(s: str) -> str:
    return re.sub(r"\s+", " ", s).strip().casefold()


LEAK_MIN_CHARS = 20  # câu ngắn kiểu "ok chốt" trùng nhau là tất yếu; chỉ chống rò rỉ câu đủ đặc trưng


def is_leak(text: str, banned: set[str]) -> bool:
    n = norm_text(text)
    return len(n) >= LEAK_MIN_CHARS and n in banned


def load_vn_texts(ai_dir: Path) -> set[str]:
    path = ai_dir / "samples" / "vn_dataset.json"
    if not path.exists():
        print(f"[cảnh báo] không thấy {path}; bỏ qua kiểm tra trùng với vn_dataset.json", file=sys.stderr)
        return set()
    data = json.loads(path.read_text(encoding="utf-8"))
    return {norm_text(m["text"]) for c in data["cases"] for m in c["request"]["messages"]}


def build_samples(rng: random.Random, banned: set[str]) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    seen: set[tuple] = set()
    for tag, count, fn in PLAN:
        made = attempts = 0
        while made < count:
            attempts += 1
            if attempts > count * 60:
                raise RuntimeError(f"Không sinh đủ mẫu cho {tag}")
            ref = make_ref(rng)
            noisy = tag == "sched_noisy"
            scn = rng.choice(NOISY_BASES)(rng, ref, "sched_noisy") if noisy else fn(rng, ref)
            if scn.outcome == "scheduled" and scn.when.d <= ref.date() and scn.when.h * 60 <= ref.hour * 60 + 60:
                continue
            texts, ev_idx, style, _ = build_texts(rng, scn, noisy)
            key = (tuple(texts), ref.date())
            if key in seen or any(is_leak(t, banned) for t in texts):
                continue
            ids = [uuid_for(rng) for _ in texts]
            try:
                request = schemas.AnalyzeRequest(
                    groupId=GROUP_ID, triggerMessageId=str(ids[-1]), timezone=TZ_NAME,
                    messages=[{"id": str(u), "seq": i + 1, "text": t} for i, (u, t) in enumerate(zip(ids, texts))],
                )
                ctx = context_builder.build_context(request, reference_now=ref)
                short_ids = sorted(ctx.uuid_to_short_id[ids[i]] for i in ev_idx)  # KeyError nếu bị lọc nhiễu
            except KeyError:
                continue  # tin làm căn cứ bị context_builder coi là nhiễu -> bỏ kịch bản này
            gold = gold_json(scn.outcome, short_ids, scn)
            assistant = dump(gold)
            messages = capture_prompt(request, ctx, assistant)  # chạy luôn parse + validate_pair
            out.append({
                "tag": tag, "style": style, "outcome": scn.outcome, "ref": ref, "scn": scn, "request": request,
                "ctx": ctx, "ev_idx": ev_idx, "gold": gold,
                "record": {"messages": messages + [{"role": "assistant", "content": assistant}]},
            })
            seen.add(key)
            made += 1
    rng.shuffle(out)
    return out


# --------------------------------------------------------------------------------------
# Bộ đánh giá đời thực (viết tay, 25 ca)
# --------------------------------------------------------------------------------------
def E(id_, name, cat, ref, msgs, ev, desc, when=None, lead=None, loc=None, q=None):
    return dict(id=id_, name=name, cat=cat, ref=ref, msgs=msgs, ev=ev, desc=desc, when=when, lead=lead, loc=loc, q=q)


EVAL_SPECS = [
    E("RW-01", "Tối mai họp Google Meet, đồng ý rời rạc", "scheduled", "2026-12-16T10:05",
      ["mn ơi tối mai họp nhóm đc ko, tầm 8h", "đc nha", "ok 8h tối mai gg meet nha", "chốt luôn", "@ai tạo lịch giúp"],
      [3, 4], "Ngày tương đối 'tối mai', teencode, địa điểm online, không nêu nhắc trước.",
      when=("2026-12-17", "20:00"), loc="Google Meet"),
    E("RW-02", "T6 tuần sau, nhắc trước nằm trong tin gọi bot", "scheduled", "2026-12-18T21:30",
      ["Họp tổng kết t6 tuần sau nha, 14h30 ở phòng C101", "bên mình ok nha", "@ai đặt lịch, nhắc trc 30p"],
      [1, 2], "Thứ + 'tuần sau', leadMinutes lấy từ tin @ai.", when=("2026-12-25", "14:30"), lead=30, loc="phòng C101"),
    E("RW-03", "CN tuần này, đổi giờ giữa chừng", "scheduled", "2026-12-21T18:00",
      ["Họp chốt đề tài cn tuần này 9h sáng nhé", "9h sáng sớm quá, lùi 10h30 đc ko?", "ok 10h30 nha", "@ai tạo lịch giúp nhóm"],
      [1, 3], "Chủ nhật tuần này, giờ cuối là 10h30.", when=("2026-12-27", "10:30")),
    E("RW-04", "Chat nhiều nhiễu, có mốc giờ gây nhiễu, nhắc trước 1 tiếng", "scheduled", "2026-12-22T20:10",
      ["ai có sạc dự phòng cho mượn xíu", "mốt họp nhóm đc k mn? 3h chiều ở phòng lab 2",
       "mai mình thi lúc 7h30 nha, sợ quá", "ok mốt 3h chiều nhé", "nhắc trước 1 tiếng giúp mình luôn", "@ai tạo lịch"],
      [2, 4, 5], "Giờ thi 7h30 là nhiễu; ngày 'mốt'; lead 60 phút.", when=("2026-12-24", "15:00"), lead=60, loc="phòng lab 2"),
    E("RW-05", "Không dấu, tối nay", "scheduled", "2026-12-17T13:00",
      ["toi nay hop nhom luc 8h30 dc ko cac ban", "dc, hop qua zoom nha", "ok chot", "@ai tao lich giup nhom"],
      [1, 2, 3], "Chat không dấu hoàn toàn; gợi ý thời gian của context_builder sẽ sai (08:30), đáp án đúng là 20:30.",
      when=("2026-12-17", "20:30"), loc="Zoom"),
    E("RW-06", "Chốt, bị phản đối, rồi chốt lại", "scheduled", "2026-12-28T09:00",
      ["Họp ôn thi thứ 4 tuần này 9h sáng nhé", "chốt 9h", "khoan, 9h mình bận, 2h chiều đc ko?",
       "ừ 2h chiều cũng được, chốt luôn 2h chiều nhé", "@ai chốt lịch"],
      [1, 4], "Giống lỗi AI-13: giờ cuối 14:00, leadMinutes phải null.", when=("2026-12-30", "14:00")),
    E("RW-07", "Ngày không năm vắt qua năm mới", "scheduled", "2026-12-30T10:00",
      ["Họp kick-off ngày 5/1 nhé mn, 9h sáng ở ms teams", "oki", "@ai tạo lịch nhắc trước 15p"],
      [1, 2], "dd/mm không có năm nhưng đã sang 2027.", when=("2027-01-05", "09:00"), lead=15, loc="Microsoft Teams"),
    E("RW-08", "Ngày và giờ nằm ở hai tin khác nhau", "scheduled", "2027-01-08T16:20",
      ["T2 tuần sau họp nhóm nha mn", "mấy giờ?", "7h tối đi, ai đi làm về kịp", "ok 7h tối", "@ai tạo lịch giúp"],
      [1, 3], "Ngày ở tin 1, giờ ở tin 3.", when=("2027-01-11", "19:00")),
    E("RW-09", "Ngày kia, giờ 24h, địa điểm trong nhà", "scheduled", "2027-01-16T09:00",
      ["ngày kia họp báo cáo cuối kỳ 15h tại sảnh tầng 1 nhé", "đồng ý", "@ai lên lịch giúp nhóm"],
      [0, 1], "Ngày kia = thứ Hai 18/01.", when=("2027-01-18", "15:00"), loc="sảnh tầng 1"),
    E("RW-10", "Sáng mai, đổi giờ hai lần", "scheduled", "2027-01-19T11:00",
      ["sáng mai họp nhóm lúc 9h nhé", "9h mình có tiết, 10h30 đc không?", "đc, 10h30 nha", "ok chốt 10h30 sáng mai", "@ai tạo lịch giúp"],
      [3], "Chỉ tin cuối nêu đủ ngày + giờ cuối cùng.", when=("2027-01-20", "10:30")),
    E("RW-11", "Thiếu ngày", "needs_clarification", "2026-12-16T15:00",
      ["họp nhóm lúc 8h tối nhé mn", "ok chốt", "@ai tạo lịch giúp"], [0],
      "Có giờ, không có ngày (lỗi AI-16): không được tự gán 'hôm nay'.", q="Nhóm định họp lúc 20h vào ngày nào?"),
    E("RW-12", "Chỉ có buổi, không có giờ", "needs_clarification", "2026-12-17T21:00",
      ["tối mai họp nhóm nha", "ok", "@ai đặt lịch giúp"], [0],
      "'Tối mai' không phải giờ cụ thể (lỗi AI-17): không được bịa 19h/20h.", q="Nhóm định họp tối mai lúc mấy giờ?"),
    E("RW-13", "Có ngày và địa điểm, thiếu giờ", "needs_clarification", "2027-01-04T09:00",
      ["t6 tuần này họp ở phòng B204 nha mọi người", "ok chốt", "@ai tạo lịch"], [0],
      "Thứ Sáu 08/01 tại phòng B204 nhưng chưa có giờ.", q="Nhóm định họp thứ 6 tuần này tại phòng B204 lúc mấy giờ?"),
    E("RW-14", "Ngày mơ hồ 'cuối tuần'", "needs_clarification", "2026-12-23T12:00",
      ["cuối tuần này họp nhóm 9h sáng đi", "ok chốt", "@ai tạo lịch giúp"], [0],
      "'Cuối tuần' chưa xác định thứ 7 hay chủ nhật.", q="Nhóm định họp lúc 9h vào thứ 7 hay chủ nhật cuối tuần này?"),
    E("RW-15", "Chốt chung chung, thiếu cả ngày lẫn giờ", "needs_clarification", "2026-12-18T17:00",
      ["Mn ơi chốt họp nhé", "ok chốt luôn", "@ai tạo lịch giúp"], [1],
      "Có lời chốt nhưng không có mốc thời gian nào.", q="Nhóm định họp vào ngày nào và lúc mấy giờ?"),
    E("RW-16", "Đề xuất đổi giờ chưa được xác nhận", "needs_clarification", "2026-12-29T10:00",
      ["mai 2h chiều họp nhóm nha", "khoan, 2h chiều mình kẹt, 4h chiều đc k?", "@ai xem giúp nhóm"], [0, 1],
      "Hai mốc 14h và 16h, chưa ai chốt.", q="Nhóm chọn họp lúc 14h hay 16h ngày mai?"),
    E("RW-17", "Xung đột về ngày", "needs_clarification", "2027-01-11T08:00",
      ["Họp nhóm t5 tuần này 19h nhé", "t5 mình ko đi đc, dời sang t6 đc ko?", "@ai tạo lịch giúp nhóm"], [0, 1],
      "Thứ 5 14/01 hay thứ 6 15/01, cùng 19h.", q="Nhóm chọn họp lúc 19h thứ 5 hay thứ 6 tuần này?"),
    E("RW-18", "Đã chốt nhưng bị phản đối sau đó", "needs_clarification", "2027-01-14T19:00",
      ["Chủ nhật tuần này họp lúc 9h tại Zoom nhé", "chốt luôn", "Khoan, 9h sáng cn mình bận, 14h được không?", "@ai chốt lịch giúp nhóm"], [0, 2],
      "Giống AI-10: chốt 9h rồi có người đề nghị 14h, chưa chốt lại.", q="Nhóm chọn họp lúc 9h hay 14h chủ nhật tuần này?"),
    E("RW-19", "Phản đối không đưa giờ thay thế, có nhiễu", "needs_clarification", "2027-01-16T20:00",
      ["haha", "mốt họp nhóm 7h tối nha", "mốt 7h tối mình có lớp tiếng Anh mất rồi", "@ai xem giúp"], [1, 2],
      "Không còn giờ nào được đề xuất thay thế.", q="Nhóm họp ngày kia lúc mấy giờ, vì 19h có người bận?"),
    E("RW-20", "Ba mốc giờ khác nhau", "needs_clarification", "2027-02-01T09:00",
      ["Họp ngày 5/2 lúc 8h30 nhé", "mình rảnh 10h thôi", "hay 14h đi", "@ai nhóm họp lúc nào?"], [0, 1, 2],
      "Ba người ba mốc giờ.", q="Nhóm chọn họp lúc 8h30, 10h hay 14h ngày 5/2?"),
    E("RW-21", "Tán gẫu thuần túy", "no_action", "2026-12-16T12:00",
      ["hôm nay trời mát quá", "ai ăn trưa chưa", "tối nay đá bóng không", "@ai kiểm tra giúp"], [],
      "Không có ý định lên lịch họp."),
    E("RW-22", "Phủ định chốt", "no_action", "2026-12-18T09:00",
      ["t6 tuần sau họp 9h nhé?", "chưa chốt đâu, để tối nay bàn tiếp", "@ai kiểm tra lịch giúp nhóm"], [],
      "Có đề xuất nhưng bị phủ định tường minh."),
    E("RW-23", "Hủy họp", "no_action", "2026-12-21T08:00",
      ["tuần này khỏi họp nha mn, thầy hoãn rồi", "ok để thầy rảnh rồi tính", "@ai xem giúp nhóm"], [],
      "Họp bị hủy, không có lịch mới."),
    E("RW-24", "Nhắc tới buổi họp cũ, không có lịch mới", "no_action", "2027-01-05T14:00",
      ["biên bản họp lần trước mình gửi vào Drive rồi nha", "cảm ơn nha", "@ai xem giúp nhóm có lịch nào chưa"], [],
      "Chỉ nói về buổi họp đã qua."),
    E("RW-25", "Chat không dấu, không lịch", "no_action", "2027-01-12T10:00",
      ["hom nay ai nop bai chua", "minh nop roi", "thay gui mail roi do mn", "@ai kiem tra giup"], [],
      "Không dấu, nội dung không liên quan lịch."),
]


def build_eval(ai_dir: Path) -> dict[str, Any]:
    cases = []
    for n, spec in enumerate(EVAL_SPECS, start=1):
        ref = datetime.fromisoformat(spec["ref"]).replace(tzinfo=TZ)
        ids = [str(uuid.UUID(f"{n:08x}-0000-4000-8000-{i + 1:012x}")) for i in range(len(spec["msgs"]))]
        request = {
            "groupId": GROUP_ID, "triggerMessageId": ids[-1], "timezone": TZ_NAME,
            "messages": [{"id": i, "seq": s + 1, "text": t} for s, (i, t) in enumerate(zip(ids, spec["msgs"]))],
        }
        evidence = [ids[i] for i in spec["ev"]]
        reminder = None
        if spec["cat"] == "scheduled":
            d, hm = spec["when"]
            hh, mm = map(int, hm.split(":"))
            reminder = {"title": TITLE, "startsAt": iso(date.fromisoformat(d), hh, mm), "timezone": TZ_NAME,
                        "leadMinutes": spec["lead"]}
            if spec["loc"]:
                reminder["location"] = spec["loc"]
        cases.append({
            "id": spec["id"], "name": spec["name"], "category": spec["cat"], "description": spec["desc"],
            "referenceNow": ref.isoformat(), "request": request,
            "expected": {"outcome": spec["cat"], "evidenceMessageIds": evidence, "reminder": reminder, "question": spec["q"]},
        })
    return {
        "version": "1.0",
        "description": (
            "25 ca chat nhóm đời thực mới, dùng để test độc lập sau khi fine-tune (không có trong train). "
            "Cùng format vn_dataset.json; thêm trường `referenceNow` vì các ca dùng ngày tương đối: khi chạy LLM phải "
            "gọi build_context(request, reference_now=referenceNow) thay vì giờ hệ thống."
        ),
        "cases": cases,
    }


# --------------------------------------------------------------------------------------
# Kiểm tra
# --------------------------------------------------------------------------------------
LEAD_RE = re.compile(r"nhac\s+(?:lich\s+)?(?:truoc|trc)\s+\d+", re.IGNORECASE)


def validate(samples: list[dict[str, Any]], train_path: Path, eval_obj: dict[str, Any], banned: set[str]) -> dict[str, Any]:
    lines = train_path.read_text(encoding="utf-8").splitlines()
    problems: list[str] = []
    if len(lines) != len(samples):
        problems.append(f"số dòng file ({len(lines)}) != số mẫu sinh ra ({len(samples)})")
    counts: collections.Counter = collections.Counter()
    for n, (line, s) in enumerate(zip(lines, samples), start=1):
        try:
            rec = json.loads(line)
            msgs = rec["messages"]
            assert list(rec) == ["messages"] and [m["role"] for m in msgs] == ["system", "user", "assistant"]
            assert all(list(m) == ["role", "content"] for m in msgs)
            assert msgs[0]["content"] == llm_client.SYSTEM_PROMPT, "system lệch SYSTEM_PROMPT"
            # user phải đúng bằng prompt do code thật dựng lại từ request + context
            expect = (f"{s['ctx'].prompt_text}\n\nHãy phân tích hội thoại trên và trả về đúng JSON theo quy tắc "
                      f"(múi giờ mặc định: {s['request'].timezone}).")
            assert msgs[1]["content"] == expect, "user lệch prompt của llm_client/context_builder"
            data = json.loads(msgs[2]["content"])
            assert list(data) == ["outcome", "evidenceShortIds", "reminder", "question"], "sai bộ khóa"
            result = llm_client._parse_llm_payload(msgs[2]["content"], s["request"], s["ctx"])  # AnalyzeResult + validate_pair
            schemas.validate_pair(s["request"], result)
            assert result.outcome.value == s["outcome"]
            rem = result.reminder
            if result.outcome.value == "scheduled":
                assert rem.startsAt.isoformat() == s["scn"].when.starts_at
                if rem.leadMinutes is not None:
                    assert any(LEAD_RE.search(strip_accents(m.text)) for m in s["request"].messages), "leadMinutes không có căn cứ"
                else:
                    assert not any(LEAD_RE.search(strip_accents(m.text)) for m in s["request"].messages), "bỏ sót leadMinutes"
            else:
                assert rem is None
                if result.outcome.value == "needs_clarification":
                    assert result.question
                else:
                    assert not result.evidenceMessageIds and result.question is None
            for m in s["request"].messages:
                assert not is_leak(m.text, banned), f"trùng nguyên văn với vn_dataset/eval: {m.text!r}"
            counts[s["outcome"]] += 1
        except Exception as exc:  # noqa: BLE001
            problems.append(f"dòng {n} ({s['tag']}): {type(exc).__name__}: {exc}")
    # Bộ eval: phải parse được bằng schema thật, căn cứ không bị lọc nhiễu, không trùng train.
    train_texts = {norm_text(m.text) for s in samples for m in s["request"].messages}
    for case in eval_obj["cases"]:
        try:
            req = schemas.AnalyzeRequest(**case["request"])
            exp = schemas.AnalyzeResult(**case["expected"])
            schemas.validate_pair(req, exp)
            ctx = context_builder.build_context(req, reference_now=datetime.fromisoformat(case["referenceNow"]))
            for uid in exp.evidenceMessageIds:
                assert uid in ctx.uuid_to_short_id, "căn cứ bị context_builder lọc mất"
            for m in req.messages:
                assert not (len(norm_text(m.text)) >= LEAK_MIN_CHARS and norm_text(m.text) in train_texts), f"eval trùng train: {m.text!r}"
        except Exception as exc:  # noqa: BLE001
            problems.append(f"eval {case['id']}: {type(exc).__name__}: {exc}")
    return {"problems": problems, "counts": counts, "total": len(lines)}


def hint_agreement(samples: list[dict[str, Any]]) -> tuple[int, int]:
    ok = tot = 0
    for s in samples:
        if s["outcome"] != "scheduled":
            continue
        tot += 1
        want = s["gold"]["reminder"]["startsAt"]
        hints = [h for t in s["ctx"].turns for h in t.time_hints]
        ok += want in hints
    return ok, tot


def report(samples: list[dict[str, Any]], v: dict[str, Any]) -> None:
    total = len(samples)
    print(f"\n=== KẾT QUẢ KIỂM TRA ===\nTổng số mẫu: {total}; hợp lệ: {total - len(v['problems'])}/{total}")
    for p in v["problems"][:20]:
        print("  LỖI:", p)
    by_o = collections.Counter(s["outcome"] for s in samples)
    print("\nPhân bổ theo outcome:")
    for o in ("scheduled", "needs_clarification", "no_action"):
        print(f"  {o:<20}{by_o[o]:>4}  ({by_o[o] / total:.1%})")
    by_t = collections.Counter(s["tag"] for s in samples)
    missing = sum(c for t, c in by_t.items() if t.startswith("missing_"))
    conflict = sum(c for t, c in by_t.items() if t.startswith("conf_"))
    print(f"\n  needs_clarification do THIẾU ngày/giờ : {missing} ({missing / total:.1%})  <- yêu cầu 35-40%")
    print(f"  needs_clarification do đổi giờ/ngày chưa chốt lại: {conflict} ({conflict / total:.1%})")
    print("\nPhân bổ theo nhánh con:")
    for t, c in sorted(by_t.items()):
        print(f"  {t:<22}{c:>4}")
    sched = [s for s in samples if s["outcome"] == "scheduled"]
    lead = sum(1 for s in sched if s["gold"]["reminder"]["leadMinutes"] is not None)
    loc = sum(1 for s in sched if s["gold"]["reminder"]["location"] is not None)
    print(f"\nscheduled: có leadMinutes {lead}/{len(sched)}, có location {loc}/{len(sched)}")
    by_s = collections.Counter(s["style"] for s in samples)
    print("Phong cách chat:", dict(by_s))
    noisy = sum(1 for s in samples if len(s["request"].messages) >= 6)
    print(f"Hội thoại >= 6 tin (nhiều nhiễu): {noisy}")
    ok, tot = hint_agreement(samples)
    print(f"Gợi ý thời gian của context_builder trùng gold ở {ok}/{tot} mẫu scheduled "
          "(phần còn lại là chat không dấu/'rưỡi'/vắt năm: model phải tự suy ra, đúng như lúc chạy thật)")


def show(samples: list[dict[str, Any]]) -> None:
    for outcome in ("scheduled", "needs_clarification"):
        s = next(x for x in samples if x["outcome"] == outcome and x["style"] == "standard" and len(x["request"].messages) >= 5)
        rec = s["record"]["messages"]
        print(f"\n===== MẪU {outcome} (nhánh {s['tag']}) =====")
        print("[system] (bỏ qua, giống hệt SYSTEM_PROMPT, %d ký tự)" % len(rec[0]["content"]))
        print("[user]\n" + rec[1]["content"])
        print("[assistant]\n" + rec[2]["content"])


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--ai-dir", type=Path, default=HERE.parent)
    ap.add_argument("--out-dir", type=Path, default=HERE)
    ap.add_argument("--seed", type=int, default=SEED)
    ap.add_argument("--validate-only", action="store_true")
    args = ap.parse_args()
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    load_ai_modules(args.ai_dir.resolve())

    eval_obj = build_eval(args.ai_dir)
    banned = load_vn_texts(args.ai_dir.resolve()) | {norm_text(m["text"]) for c in eval_obj["cases"] for m in c["request"]["messages"]}
    rng = random.Random(args.seed)
    samples = build_samples(rng, banned)

    train_path, eval_path = args.out_dir / "train_smartschedule.jsonl", args.out_dir / "eval_realworld.json"
    if not args.validate_only:
        args.out_dir.mkdir(parents=True, exist_ok=True)
        with train_path.open("w", encoding="utf-8", newline="\n") as f:
            for s in samples:
                f.write(json.dumps(s["record"], ensure_ascii=False) + "\n")
        eval_path.write_text(json.dumps(eval_obj, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
        print(f"Đã ghi {train_path} ({len(samples)} mẫu) và {eval_path} ({len(eval_obj['cases'])} ca)")
    elif not train_path.exists():
        raise SystemExit(f"Chưa có {train_path}")

    v = validate(samples, train_path, eval_obj, banned)
    report(samples, v)
    show(samples)
    ev_counts = collections.Counter(c["category"] for c in eval_obj["cases"])
    print("\neval_realworld.json:", dict(ev_counts))
    if v["problems"] or v["total"] < 300:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
