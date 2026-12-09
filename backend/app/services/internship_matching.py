"""Compare published company skills with the student's approved resume text."""
import re
import unicodedata

from app.models.company import Company
from app.models.document import DocumentType
from app.schemas.company import CompanyIntakeSummary, CompanyResponse, InternshipMatch, InternshipRecommendations
from app.services import company_intake, document_version_service


# Preserve meaningful punctuation in skills such as C++, C#, .NET and Node.js.
SKILL_TOKEN = re.compile(r"\.[^\W_]+|[^\W_]+(?:\.[^\W_]+)*(?:\+\+|#)?")


def normalized_words(text: str) -> str:
    return " ".join(SKILL_TOKEN.findall(unicodedata.normalize("NFKC", text).casefold()))


SKILL_ALIASES = {
    "javascript": ("js", "java script"),
    "typescript": ("ts", "type script"),
    "node.js": ("nodejs", "node js"),
    "react": ("react.js", "reactjs", "react js"),
    "react native": ("react-native",),
    "vue.js": ("vuejs", "vue js"),
    "c++": ("cpp", "c plus plus"),
    "c#": ("c sharp",),
    ".net": ("dotnet", "dot net"),
    "microsoft excel": ("excel", "ms excel"),
    "microsoft word": ("ms word",),
    "microsoft powerpoint": ("powerpoint", "ms powerpoint", "power point"),
    "microsoft power bi": ("power bi", "powerbi", "ms power bi"),
    "google sheets": ("g sheets",),
    "postgresql": ("postgres", "postgre sql"),
    "microsoft sql server": ("ms sql server", "mssql", "sql server"),
    "structured query language": ("sql",),
    "hypertext markup language": ("html",),
    "cascading style sheets": ("css",),
    "next.js": ("nextjs", "next js"),
    "nuxt.js": ("nuxtjs", "nuxt js"),
    "express.js": ("expressjs", "express js"),
    "tailwind css": ("tailwind", "tailwindcss"),
    "bootstrap": ("bootstrap css",),
    "web accessibility": ("website accessibility",),
    "application programming interface": ("api", "apis", "application programming interfaces"),
    "rest api": ("restful api", "rest apis", "restful apis"),
    "continuous integration": ("continuous-integration",),
    "quality assurance": ("qa",),
    "unit testing": ("unit tests",),
    "exploratory data analysis": ("eda",),
    "pivot tables": ("pivottables", "pivot table", "pivottable"),
    "power query": ("powerquery",),
    "data visualization": ("data visualisation",),
    "data cleaning": ("data cleansing",),
    "extract transform load": ("etl",),
    "jupyter notebook": ("jupyter notebooks",),
    "microsoft access": ("ms access",),
    "google looker studio": ("looker studio", "google data studio"),
    "user interface design": ("ui design",),
    "user experience design": ("ux design",),
    "wireframing": ("wireframe", "wireframes", "wire framing"),
    "prototyping": ("prototype creation",),
    "interactive prototyping": ("interactive prototype", "interactive prototypes"),
    "adobe illustrator": ("illustrator",),
    "adobe photoshop": ("photoshop",),
    "adobe premiere pro": ("premiere pro",),
    "active directory": ("microsoft active directory",),
    "computer troubleshooting": ("pc troubleshooting",),
    "local area network": ("lan", "lans", "local area networking"),
    "virtual local area network": ("vlan", "vlans", "virtual lan"),
    "dynamic host configuration protocol": ("dhcp",),
    "domain name system": ("dns",),
    "virtual private network": ("vpn", "vpns"),
    "multi-factor authentication": ("mfa", "multifactor authentication"),
    "information security": ("infosec",),
    "technical writing": ("tech writing",),
    "proofreading": ("proof-reading", "proof reading"),
    "search engine optimization": ("seo", "search engine optimisation"),
    "content management system": ("cms", "content management systems"),
    "wordpress": ("word press",),
}
SKILL_VARIANTS = {
    key: frozenset(normalized_words(label) for label in (key, *aliases))
    for key, aliases in SKILL_ALIASES.items()
}
SKILL_KEYS = {variant: key for key, variants in SKILL_VARIANTS.items() for variant in variants}
CONTACT_LINK = re.compile(r"(?:https?://|www\.)[^\s,;|]+|[^\s@,;|]+@[^\s@,;|]+")
LIST_BOUNDARY = re.compile(r"[,;|\u2022\u25cf\u25aa\u2023]+|(?<=[.!?])\s+|(?m:^[ \t]*-\s+)")


def resume_skill_segments(text: str) -> list[str]:
    cleaned = CONTACT_LINK.sub(";", unicodedata.normalize("NFKC", text).casefold())
    return [
        f" {words} " for segment in LIST_BOUNDARY.split(cleaned)
        if (words := normalized_words(segment))
    ]


def skill_found(key: str, evidence: list[str]) -> bool:
    if key == "react":
        # A React Native mention alone does not establish React web experience.
        evidence = [segment.replace(" react native ", "  ") for segment in evidence]
    return any(
        f" {variant} " in segment
        for variant in SKILL_VARIANTS.get(key, (key,))
        for segment in evidence
    )


def recommendations(db, student_id: str) -> InternshipRecommendations:
    year, semester = company_intake.term(db)
    resume = document_version_service.current_approved(db, student_id, year, semester, DocumentType.RESUME)
    if resume is None:
        return InternshipRecommendations(status="resume_required")

    resume_text = resume.extracted_text or ""
    if not normalized_words(resume_text):
        return InternshipRecommendations(status="resume_text_unavailable")

    evidence = resume_skill_segments(resume_text)

    companies = db.query(Company).filter(
        Company.is_active.is_(True),
        Company.is_moa_signed.is_(True),
    ).all()
    candidates = [company for company in companies if company.skills_wanted and company.internship_positions]
    if not candidates:
        return InternshipRecommendations(status="ready")

    intake = company_intake.summaries(db, candidates, year, semester)
    ranked = []
    for company in candidates:
        if not intake[company.id]["can_apply"]:
            continue
        skills = {}
        for label in company.skills_wanted:
            phrase = normalized_words(label)
            if phrase:
                skills.setdefault(SKILL_KEYS.get(phrase, phrase), label)
        matched = [label for key, label in skills.items() if skill_found(key, evidence)]
        if matched:
            ranked.append((company, matched, len(skills)))

    ranked.sort(key=lambda row: (-len(row[1]) / row[2], -len(row[1]), row[0].name.casefold(), row[0].id))
    return InternshipRecommendations(status="ready", items=[
        InternshipMatch(
            company=CompanyResponse.model_validate(company).model_copy(update={
                "intake": CompanyIntakeSummary.model_validate(intake[company.id]),
            }),
            matched_skills=matched,
            published_skill_count=skill_count,
        )
        for company, matched, skill_count in ranked[:6]
    ])
