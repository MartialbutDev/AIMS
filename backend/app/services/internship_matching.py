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
    "Python": (),
    "HTML": ("HyperText Markup Language",),
    "CSS": ("Cascading Style Sheets",),
    "JavaScript": ("JS", "JavaScript programming", "java script"),
    "Git": (),
    "Figma": (),
    "SQL": ("Structured Query Language",),
    "Java": (),
    "Technical Support": ("IT technical support",),
    "Troubleshooting": (),
    "Customer Service": (),
    "Graphic Design": (),
    "Database Design": (),
    "Microsoft Office": ("MS Office",),
    "Google Workspace": (),
    "Canva": (),
    "TypeScript": ("ts", "type script"),
    "Node.js": ("nodejs", "node js"),
    "React": ("react.js", "reactjs", "react js"),
    "React Native": ("react-native",),
    "Vue.js": ("vuejs", "vue js"),
    "C++": ("cpp", "c plus plus"),
    "C#": ("c sharp",),
    ".NET": ("dotnet", "dot net"),
    "Microsoft Excel": ("excel", "ms excel"),
    "Microsoft Word": ("ms word",),
    "Microsoft PowerPoint": ("powerpoint", "ms powerpoint", "power point"),
    "Microsoft Power BI": ("power bi", "powerbi", "ms power bi"),
    "Google Sheets": ("g sheets",),
    "PostgreSQL": ("postgres", "postgre sql"),
    "Microsoft SQL Server": ("ms sql server", "mssql", "sql server"),
    "Next.js": ("nextjs", "next js"),
    "Nuxt.js": ("nuxtjs", "nuxt js"),
    "Express.js": ("expressjs", "express js"),
    "Tailwind CSS": ("tailwind", "tailwindcss"),
    "Bootstrap": ("bootstrap css",),
    "Web Accessibility": ("website accessibility",),
    "Application Programming Interface": ("api", "apis", "application programming interfaces"),
    "REST API": ("restful api", "rest apis", "restful apis"),
    "Continuous Integration": ("continuous-integration",),
    "Quality Assurance": ("qa",),
    "Unit Testing": ("unit tests",),
    "Exploratory Data Analysis": ("eda",),
    "Pivot Tables": ("pivottables", "pivot table", "pivottable"),
    "Power Query": ("powerquery",),
    "Data Visualization": ("data visualisation",),
    "Data Cleaning": ("data cleansing",),
    "Extract Transform Load": ("etl",),
    "Jupyter Notebook": ("jupyter notebooks",),
    "Microsoft Access": ("ms access",),
    "Google Looker Studio": ("looker studio", "google data studio"),
    "User Interface Design": ("ui design",),
    "User Experience Design": ("ux design",),
    "Wireframing": ("wireframe", "wireframes", "wire framing"),
    "Prototyping": ("prototype creation",),
    "Interactive Prototyping": ("interactive prototype", "interactive prototypes"),
    "Adobe Illustrator": ("illustrator",),
    "Adobe Photoshop": ("photoshop",),
    "Adobe Premiere Pro": ("premiere pro",),
    "Active Directory": ("microsoft active directory",),
    "Computer Troubleshooting": ("pc troubleshooting",),
    "Local Area Network": ("lan", "lans", "local area networking"),
    "Virtual Local Area Network": ("vlan", "vlans", "virtual lan"),
    "Dynamic Host Configuration Protocol": ("dhcp",),
    "Domain Name System": ("dns",),
    "Virtual Private Network": ("vpn", "vpns"),
    "Multi-Factor Authentication": ("mfa", "multifactor authentication"),
    "Information Security": ("infosec",),
    "Technical Writing": ("tech writing",),
    "Proofreading": ("proof-reading", "proof reading"),
    "Search Engine Optimization": ("seo", "search engine optimisation"),
    "Content Management System": ("cms", "content management systems"),
    "WordPress": ("word press",),
}
SKILL_VARIANTS = {
    normalized_words(label): frozenset(normalized_words(variant) for variant in (label, *aliases))
    for label, aliases in SKILL_ALIASES.items()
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
