# backend/app/schemas/application.py
from pydantic import AliasChoices, BaseModel, Field, ConfigDict
from typing import Literal, Optional
from datetime import date, datetime
from enum import Enum


class ApplicationStatus(str, Enum):
    PENDING = "pending"
    REVIEWING = "reviewing"
    ENDORSED = "endorsed"
    INTERVIEW = "interview"
    ACCEPTED = "accepted"
    REJECTED = "rejected"
    WITHDRAWN = "withdrawn"


class ApplicationBase(BaseModel):
    company_id: str
    position: str = Field(..., min_length=2, max_length=255)
    cover_letter: Optional[str] = None


class ApplicationCreate(ApplicationBase):
    # ✅ Optional — server validates ownership + verification
    resume_id: Optional[str] = None
    application_letter_id: Optional[str] = None


class ApplicationUpdate(BaseModel):
    status: Optional[ApplicationStatus] = None
    interview_date: Optional[datetime] = None
    feedback: Optional[str] = Field(None, max_length=2000)


class DocumentSummary(BaseModel):
    """Compact view of an attached document."""
    id: str
    type: str
    original_filename: Optional[str] = Field(
        default=None, validation_alias=AliasChoices("display_filename", "original_filename")
    )
    verification_status: str
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)


class AcceptanceLetterSummary(BaseModel):
    status: Literal["missing", "pending", "verified", "rejected"] = "missing"
    submission_id: Optional[str] = None
    review_notes: Optional[str] = None
    group_copy: bool = False


class StartScheduleInput(BaseModel):
    start_date: date
    reporting_instructions: str = Field(default="", max_length=500)


class StartScheduleSummary(StartScheduleInput):
    updated_at: datetime
    status: Literal["proposed", "returned", "confirmed"] = "proposed"
    return_reason: str | None = None


class ApplicationResponse(BaseModel):
    id: str
    student_id: str
    student_name: Optional[str] = None
    student_email: Optional[str] = None
    company_id: str
    company_name: Optional[str] = None
    position: str
    cover_letter: Optional[str] = None

    # ✅ IDs + embedded docs
    resume_id: Optional[str] = None
    application_letter_id: Optional[str] = None
    resume: Optional[DocumentSummary] = None
    application_letter: Optional[DocumentSummary] = None

    acceptance_letter_status: Optional[str] = None
    acceptance_letter: Optional[AcceptanceLetterSummary] = None
    start_schedule: Optional[StartScheduleSummary] = None
    deployment_id: Optional[str] = None
    completion_certificate_available: bool = False
    deployment_status: Optional[str] = None
    deployment_date: Optional[date] = None
    signed_placement_letter_available: bool = False
    student_letter_status: Optional[str] = None
    coordinator_id: Optional[str] = None
    coordinator_name: Optional[str] = None
    faculty_letter_id: Optional[str] = None
    status: ApplicationStatus
    applied_date: datetime
    updated_date: Optional[datetime] = None
    interview_date: Optional[datetime] = None
    feedback: Optional[str] = None

    model_config = ConfigDict(from_attributes=True)
