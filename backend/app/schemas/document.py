
"""Pydantic schemas for AIMS internship documents.

DocumentType is synchronized with the SQLAlchemy model.
Existing response structures are preserved.
"""

from pydantic import (
    BaseModel,
    ConfigDict,
)

from typing import (
    Optional,
    Dict,
    Any,
)

from datetime import datetime
from enum import Enum


class DocumentType(str, Enum):
    RESUME = "resume"
    APPLICATION_LETTER = "application_letter"

    ORIENTATION = "orientation"
    WAIVER = "waiver"
    MEDICAL_CERTIFICATE = "medical_certificate"
    INTERNSHIP_PLAN = "internship_plan"
    INTERNSHIP_CONTRACT = "internship_contract"
    INTERNSHIP_PLAN_CONTRACT = "internship_plan_contract"
    INSURANCE = "insurance"

    ENDORSEMENT_LETTER = "endorsement_letter"
    ACCEPTANCE_LETTER = "acceptance_letter"
    CERTIFICATE_OF_COMPLETION = "certificate_of_completion"

    REQUIREMENTS = "requirements"
    DOCUMENT = "document"
    TRANSCRIPT = "transcript"
    USER_ID = "user_id"


class DocumentBase(BaseModel):
    type: DocumentType
    description: Optional[str] = None
    file_path: str


class DocumentCreate(DocumentBase):
    uploaded_by: str


class DocumentResponse(BaseModel):
    version_status: Optional[str] = None
    version_label: Optional[str] = None
    is_current_approved: bool = False
    current_approved_id: Optional[str] = None
    id: str
    type: str

    description: Optional[str] = None
    original_filename: Optional[str] = None

    file_path: str
    verification_status: str

    extracted_text: Optional[str] = None
    validation_confidence: Optional[int] = None
    validation_message: Optional[str] = None

    created_at: datetime
    updated_at: Optional[datetime] = None

    model_config = ConfigDict(
        from_attributes=True
    )


class DocumentUploadResponse(BaseModel):
    verified: bool
    status: str

    document: DocumentResponse

    extracted_text: str
    file_type: str

    validation: Optional[
        Dict[str, Any]
    ] = None
