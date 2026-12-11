from fastapi import FastAPI
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import inspect, text

from app.core.config import settings
from app.core.validation_messages import validation_exception_handler
from app.db import engine

# models 패키지 import 시 User / Project / SubProject / SubTask 가 모두 등록된다.
from app.models import Base  # noqa: F401
from app.models.equipment import DEFAULT_EQUIPMENT_BOARD_NAME
from app.models.project import DEFAULT_PROJECT_TYPES_JSON
from app.routers.auth import router as auth_router
from app.routers.equipment import router as equipment_router
from app.routers.field_schemas import router as field_schemas_router
from app.routers.projects import router as projects_router
from app.routers.templates import router as templates_router
from app.routers.users import router as users_router
from app.routers.workflow import router as workflow_router

Base.metadata.create_all(bind=engine)


def _migrate_legacy_project_templates_to_default_major_project(connection) -> None:
    default_major_project_id = connection.execute(
        text("SELECT id FROM major_projects WHERE is_default = TRUE LIMIT 1")
    ).scalar()
    if default_major_project_id is None:
        return

    rows = connection.execute(
        text(
            """
            SELECT id, project_type
            FROM project_field_schemas
            WHERE project_type LIKE 'project\\_%\\_template\\_%' ESCAPE '\\'
            """
        )
    ).all()
    for row in rows:
        schema_id = row._mapping["id"]
        next_key = f"major_project_{default_major_project_id}_template_legacy_{schema_id}"
        connection.execute(
            text(
                """
                UPDATE project_field_schemas
                SET project_type = :next_key
                WHERE id = :schema_id
                """
            ),
            {"next_key": next_key, "schema_id": schema_id},
        )


def _migrate_equipment_to_default_board(connection) -> None:
    """B-112: 그룹이 생기기 전의 장비 줄·열·이력을 기본 그룹으로 옮긴다."""
    orphan_tables = ("equipment_columns", "equipment", "equipment_history")
    has_orphans = any(
        connection.execute(
            text(f"SELECT 1 FROM {table} WHERE board_id IS NULL LIMIT 1")
        ).first()
        for table in orphan_tables
    )
    if has_orphans:
        connection.execute(
            text(
                """
                INSERT INTO equipment_boards (name, is_default)
                SELECT :name, TRUE
                WHERE NOT EXISTS (SELECT 1 FROM equipment_boards WHERE is_default = TRUE)
                """
            ),
            {"name": DEFAULT_EQUIPMENT_BOARD_NAME},
        )
        for table in orphan_tables:
            connection.execute(
                text(
                    f"""
                    UPDATE {table}
                    SET board_id = (SELECT id FROM equipment_boards WHERE is_default = TRUE LIMIT 1)
                    WHERE board_id IS NULL
                    """
                )
            )
    if engine.dialect.name == "postgresql":
        # 열 이름은 이제 '그룹 안에서' 고유하다. 예전의 전체 고유 제약을 걷어 낸다.
        connection.execute(
            text("ALTER TABLE equipment_columns DROP CONSTRAINT IF EXISTS equipment_columns_label_key")
        )
        connection.execute(
            text(
                "CREATE UNIQUE INDEX IF NOT EXISTS uq_equipment_columns_board_label "
                "ON equipment_columns (board_id, label)"
            )
        )


def _ensure_additive_schema_updates() -> None:
    """Apply tiny additive updates that create_all cannot add to existing tables."""
    inspector = inspect(engine)
    table_names = inspector.get_table_names()
    if "projects" not in table_names:
        return

    statements: list[str] = []

    subproject_columns = {
        column["name"] for column in inspector.get_columns("subprojects")
    }
    if "custom_fields" not in subproject_columns:
        statements.append("ALTER TABLE subprojects ADD COLUMN custom_fields TEXT")
    if "weight" not in subproject_columns:
        statements.append("ALTER TABLE subprojects ADD COLUMN weight INTEGER")
    if "inreviewer_id" not in subproject_columns:
        statements.append(
            "ALTER TABLE subprojects ADD COLUMN inreviewer_id INTEGER REFERENCES users(id) ON DELETE SET NULL"
        )
    if "created_by" not in subproject_columns:
        statements.append(
            "ALTER TABLE subprojects ADD COLUMN created_by INTEGER REFERENCES users(id) ON DELETE SET NULL"
        )
    if "edit_version" not in subproject_columns:
        statements.append("ALTER TABLE subprojects ADD COLUMN edit_version INTEGER NOT NULL DEFAULT 1")

    if "projects" in table_names:
        project_columns = {
            column["name"] for column in inspector.get_columns("projects")
        }
        if "major_project_id" not in project_columns:
            statements.append(
                "ALTER TABLE projects ADD COLUMN major_project_id INTEGER REFERENCES major_projects(id) ON DELETE RESTRICT"
            )
        if "start_date" not in project_columns:
            statements.append("ALTER TABLE projects ADD COLUMN start_date DATE")
        if "end_date" not in project_columns:
            statements.append("ALTER TABLE projects ADD COLUMN end_date DATE")
        if "vehicle_sets" not in project_columns:
            statements.append("ALTER TABLE projects ADD COLUMN vehicle_sets TEXT NOT NULL DEFAULT '[]'")
        if "edit_version" not in project_columns:
            statements.append("ALTER TABLE projects ADD COLUMN edit_version INTEGER NOT NULL DEFAULT 1")

    if "project_field_schemas" in table_names:
        field_schema_columns = {
            column["name"] for column in inspector.get_columns("project_field_schemas")
        }
        if "weight" not in field_schema_columns:
            statements.append(
                "ALTER TABLE project_field_schemas ADD COLUMN weight INTEGER NOT NULL DEFAULT 5"
            )
        if "edit_version" not in field_schema_columns:
            statements.append(
                "ALTER TABLE project_field_schemas ADD COLUMN edit_version INTEGER NOT NULL DEFAULT 1"
            )

    if "major_projects" in table_names:
        major_project_columns = {
            column["name"] for column in inspector.get_columns("major_projects")
        }
        if "project_types" not in major_project_columns:
            statements.append("ALTER TABLE major_projects ADD COLUMN project_types TEXT")
        if "created_by" not in major_project_columns:
            statements.append(
                "ALTER TABLE major_projects ADD COLUMN created_by INTEGER REFERENCES users(id) ON DELETE SET NULL"
            )

    if "project_execution_history" in table_names:
        history_columns = {
            column["name"]
            for column in inspector.get_columns("project_execution_history")
        }
        if "manual_override" not in history_columns:
            # Postgres/SQLite 모두에서 동작하는 형태(FALSE 키워드는 양쪽 지원).
            # Postgres는 아래에서 'IF NOT EXISTS'로 치환된다.
            statements.append(
                "ALTER TABLE project_execution_history "
                "ADD COLUMN manual_override BOOLEAN NOT NULL DEFAULT FALSE"
            )
        if engine.dialect.name == "postgresql":
            statements.extend(
                [
                    "ALTER TABLE project_execution_history ALTER COLUMN project_id DROP NOT NULL",
                    "ALTER TABLE project_execution_history ALTER COLUMN subproject_id DROP NOT NULL",
                ]
            )

    if "progress_logs" in table_names:
        progress_log_columns = {
            column["name"] for column in inspector.get_columns("progress_logs")
        }
        if "subproject_id" not in progress_log_columns:
            statements.append(
                "ALTER TABLE progress_logs ADD COLUMN subproject_id INTEGER REFERENCES subprojects(id) ON DELETE CASCADE"
            )
        # B-124: 진행률 기록의 업무 단계
        if "stage" not in progress_log_columns:
            statements.append("ALTER TABLE progress_logs ADD COLUMN stage VARCHAR(20)")

    # B-111: 스톱워치가 잰 시간을 검증 시간에 자동으로 더할 위치
    if "work_logs" in table_names:
        work_log_columns = {column["name"] for column in inspector.get_columns("work_logs")}
        if "time_stage" not in work_log_columns:
            statements.append("ALTER TABLE work_logs ADD COLUMN time_stage VARCHAR(20)")
        if "time_part" not in work_log_columns:
            statements.append("ALTER TABLE work_logs ADD COLUMN time_part VARCHAR(10)")
        if "credited_sec" not in work_log_columns:
            statements.append("ALTER TABLE work_logs ADD COLUMN credited_sec INTEGER NOT NULL DEFAULT 0")

    # B-112 / B-109: 장비 그룹(board_id), 열 너비, 칸 서식
    if "equipment_columns" in table_names:
        equipment_column_columns = {
            column["name"] for column in inspector.get_columns("equipment_columns")
        }
        if "board_id" not in equipment_column_columns:
            statements.append(
                "ALTER TABLE equipment_columns ADD COLUMN board_id INTEGER REFERENCES equipment_boards(id) ON DELETE CASCADE"
            )
        if "width" not in equipment_column_columns:
            statements.append("ALTER TABLE equipment_columns ADD COLUMN width INTEGER")
    if "equipment" in table_names:
        equipment_columns = {column["name"] for column in inspector.get_columns("equipment")}
        if "board_id" not in equipment_columns:
            statements.append(
                "ALTER TABLE equipment ADD COLUMN board_id INTEGER REFERENCES equipment_boards(id) ON DELETE CASCADE"
            )
        if "formats_json" not in equipment_columns:
            statements.append("ALTER TABLE equipment ADD COLUMN formats_json TEXT")
    if "equipment_history" in table_names:
        equipment_history_columns = {
            column["name"] for column in inspector.get_columns("equipment_history")
        }
        if "board_id" not in equipment_history_columns:
            statements.append("ALTER TABLE equipment_history ADD COLUMN board_id INTEGER")

    if engine.dialect.name == "postgresql":
        statements = [
            statement.replace("ADD COLUMN ", "ADD COLUMN IF NOT EXISTS ")
            for statement in statements
        ]

    with engine.begin() as connection:
        for statement in statements:
            connection.execute(text(statement))
        if "equipment_boards" in inspect(engine).get_table_names():
            _migrate_equipment_to_default_board(connection)
        if "progress_logs" in inspect(engine).get_table_names():
            # B-104: 진행률 기록으로 완료된 하위 프로젝트는 완료일이 비어 있었다.
            # 마지막 진행률 기록 날짜로 채운다 (이미 적힌 완료일은 그대로).
            connection.execute(
                text(
                    """
                    UPDATE subprojects
                    SET completed_on = (
                        SELECT MAX(pl.work_date) FROM progress_logs pl
                        WHERE pl.subproject_id = subprojects.id
                    )
                    WHERE status = 'completed'
                      AND completed_on IS NULL
                      AND EXISTS (
                        SELECT 1 FROM progress_logs pl WHERE pl.subproject_id = subprojects.id
                      )
                    """
                )
            )
        if "project_execution_history" in inspect(engine).get_table_names():
            # 스톱워치 완료 한 번에 자동 이력이 두 줄씩 쌓이던 문제(2026-10-16 수정)로
            # 이미 생긴 중복을 정리한다. 자동으로 만든 줄만, 같은 사람·같은 하위 프로젝트에서
            # 가장 최근 줄 하나만 남긴다. 관리자가 직접 고친 줄(manual_override)은 건드리지 않는다.
            connection.execute(
                text(
                    """
                    DELETE FROM project_execution_history
                    WHERE manual_override = FALSE
                      AND subproject_id IS NOT NULL
                      AND id NOT IN (
                        SELECT MAX(id) FROM project_execution_history
                        WHERE manual_override = FALSE AND subproject_id IS NOT NULL
                        GROUP BY subproject_id, user_id
                      )
                    """
                )
            )
        if "major_projects" in inspect(engine).get_table_names():
            connection.execute(
                text(
                    """
                    INSERT INTO major_projects (name, project_types, is_default)
                    SELECT '미분류/기본 대프로젝트', :project_types, TRUE
                    WHERE NOT EXISTS (
                        SELECT 1 FROM major_projects WHERE is_default = TRUE
                    )
                    """
                ),
                {"project_types": DEFAULT_PROJECT_TYPES_JSON},
            )
            connection.execute(
                text(
                    """
                    UPDATE major_projects
                    SET project_types = :project_types
                    WHERE project_types IS NULL OR project_types = ''
                    """
                ),
                {"project_types": DEFAULT_PROJECT_TYPES_JSON},
            )
            connection.execute(
                text(
                    """
                    INSERT INTO major_project_members (major_project_id, user_id)
                    SELECT mp.id, u.id
                    FROM major_projects mp
                    CROSS JOIN users u
                    WHERE mp.is_default = TRUE
                      AND u.is_active = TRUE
                      AND NOT EXISTS (
                        SELECT 1
                        FROM major_project_members mpm
                        WHERE mpm.major_project_id = mp.id
                          AND mpm.user_id = u.id
                      )
                    """
                )
            )
            connection.execute(
                text(
                    """
                    UPDATE projects
                    SET major_project_id = (
                        SELECT id FROM major_projects WHERE is_default = TRUE LIMIT 1
                    )
                    WHERE major_project_id IS NULL
                    """
                )
            )
            if "project_field_schemas" in inspect(engine).get_table_names():
                _migrate_legacy_project_templates_to_default_major_project(connection)
        if "subproject_assignees" in inspect(engine).get_table_names():
            connection.execute(
                text(
                    """
                    INSERT INTO subproject_assignees (subproject_id, user_id)
                    SELECT sp.id, sp.assignee_id
                    FROM subprojects sp
                    WHERE sp.assignee_id IS NOT NULL
                      AND NOT EXISTS (
                        SELECT 1
                        FROM subproject_assignees sa
                        WHERE sa.subproject_id = sp.id
                          AND sa.user_id = sp.assignee_id
                      )
                    """
                )
            )
        role_tables = (
            ("subproject_verifiers", "verifier_id"),
            ("subproject_reviewers", "reviewer_id"),
            ("subproject_inreviewers", "inreviewer_id"),
        )
        available_tables = set(inspect(engine).get_table_names())
        for table_name, column_name in role_tables:
            if table_name not in available_tables:
                continue
            connection.execute(
                text(
                    f"""
                    INSERT INTO {table_name} (subproject_id, user_id)
                    SELECT sp.id, sp.{column_name}
                    FROM subprojects sp
                    WHERE sp.{column_name} IS NOT NULL
                      AND NOT EXISTS (
                        SELECT 1 FROM {table_name} role_members
                        WHERE role_members.subproject_id = sp.id
                          AND role_members.user_id = sp.{column_name}
                      )
                    """
                )
            )


_ensure_additive_schema_updates()

app = FastAPI(title="KPI Collaboration Tool API")
# 입력 검사(422) 문구를 한국어로 (화면이 그대로 보여 준다)
app.add_exception_handler(RequestValidationError, validation_exception_handler)



app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.backend_cors_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(auth_router)
app.include_router(users_router)
app.include_router(projects_router)
app.include_router(templates_router)
app.include_router(field_schemas_router)
app.include_router(workflow_router)
app.include_router(equipment_router)

@app.get("/")
def root():
    return {"message": "Backend is running"}


@app.get("/health")
def health():
    return {"status": "ok"}
