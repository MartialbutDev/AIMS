"""Pydantic user schemas shared by mobile and web clients."""

from datetime import datetime
from typing import List, Literal, Optional

from pydantic import (
    BaseModel,
    ConfigDict,
    EmailStr,
    Field,
    field_validator
)

from app.models.user import UserRole

StudentGender = Literal["male", "female"]

class UserBase(BaseModel):
    email: EmailStr

    first_name: str = Field(
        min_length=1,
        max_length=100
    )

    # Optional: supports a full middle name or a middle initial (e.g. "M.").
    middle_name: Optional[str] = Field(
        default=None,
        max_length=100
    )

    last_name: str = Field(
        min_length=1,
        max_length=100
    )

    phone: Optional[str] = Field(
        default=None,
        max_length=20
    )

    student_id: Optional[str] = Field(
        default=None,
        max_length=50
    )

    gender: Optional[
        Literal[
            "male",
            "female",
            "other",
            "prefer_not_to_say"
        ]
    ] = None

    avatar_url: Optional[str] = None


class UserCreate(UserBase):
    gender: StudentGender | None = None

    password: str = Field(
        min_length=8,
        max_length=128
    )

    role: Optional[UserRole] = UserRole.STUDENT


class StudentCreate(UserCreate):
    gender: StudentGender


class AdminUserCreate(BaseModel):
    email: EmailStr

    first_name: str = Field(
        min_length=1,
        max_length=100
    )

    middle_name: Optional[str] = Field(
        default=None,
        max_length=100
    )

    last_name: str = Field(
        min_length=1,
        max_length=100
    )

    phone: Optional[str] = Field(
        default=None,
        max_length=20
    )

    password: str = Field(
        min_length=8,
        max_length=128
    )

    role: UserRole
    is_department_head: bool = False
    department_program: Literal["BSIT", "BSCS", "BSTCM", "BSDS"] | None = None

    @field_validator("role")
    @classmethod
    def reject_student_role(
        cls,
        value: UserRole
    ) -> UserRole:
        if value == UserRole.STUDENT:
            raise ValueError(
                "Coordinators create student accounts through roster import"
            )

        return value


class UserUpdate(BaseModel):
    first_name: Optional[str] = Field(
        default=None,
        min_length=1,
        max_length=100
    )

    middle_name: Optional[str] = Field(
        default=None,
        max_length=100
    )

    last_name: Optional[str] = Field(
        default=None,
        min_length=1,
        max_length=100
    )

    phone: Optional[str] = Field(
        default=None,
        max_length=20
    )

    student_id: Optional[str] = Field(
        default=None,
        max_length=50
    )

    gender: StudentGender | None = None

    avatar_url: Optional[str] = None


class AdminUserUpdate(BaseModel):
    """Administrative details; role and student identity are deliberately immutable."""
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    first_name: str | None = Field(default=None, min_length=1, max_length=100)
    middle_name: str | None = Field(default=None, max_length=100)
    last_name: str | None = Field(default=None, min_length=1, max_length=100)
    email: EmailStr | None = None
    phone: str | None = Field(default=None, max_length=20)
    is_active: bool | None = None

    is_department_head: bool | None = None
    is_signing_dean: bool | None = None
    department_program: Literal["BSIT", "BSCS", "BSTCM", "BSDS"] | None = None

    @field_validator("first_name", "last_name", "email", "is_active", "is_department_head", "is_signing_dean")
    @classmethod
    def required_when_supplied(cls, value):
        if value is None:
            raise ValueError("This field cannot be null")
        return value


class ChangePassword(BaseModel):
    current_password: str

    new_password: str = Field(
        min_length=8,
        max_length=128
    )


class UserResponse(UserBase):
    id: str
    email: str
    role: UserRole
    is_active: bool
    is_verified: bool
    is_department_head: bool = False
    is_signing_dean: bool = False
    department_program: str | None = None
    created_at: datetime
    updated_at: Optional[datetime] = None

    model_config = ConfigDict(
        from_attributes=True
    )


class UserImportResponse(BaseModel):
    created_count: int
    users: List[UserResponse]


class LoginRequest(BaseModel):
    email: str
    password: str
    # None preserves the existing native/API client token policy.
    remember_me: bool | None = None


class LoginResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    user: UserResponse


class ForgotPasswordRequest(BaseModel):
    email: EmailStr


class ResetPasswordRequest(BaseModel):
    token: str

    new_password: str = Field(
        min_length=8,
        max_length=128
    )


class TokenData(BaseModel):
    user_id: str
    role: UserRole
