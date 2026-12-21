import React, { useEffect, useRef, useState } from "react";
import { Link, Params, useMatches } from "react-router-dom";
import { MdOutlineChevronRight } from "@react-icons/all-files/md/MdOutlineChevronRight";
import { Input, Skeleton, Typography } from "antd";
import { MdOutlineEdit } from "@react-icons/all-files/md/MdOutlineEdit";
import { useRBAC } from "features/rbac";
import "./RQBreadcrumb.scss";

interface Props {
  loading?: boolean;
  disabled?: boolean;
  onBlur?: (updatedRecordName: string) => void;
  recordName?: string;
  placeholder?: string;
  onRecordNameUpdate?: (updatedRecordName: string) => void;
  autoFocus?: boolean;
  defaultBreadcrumbs?: {
    pathname: string;
    label: React.ReactNode;
    disabled?: boolean;
    isEditable?: boolean;
  }[];
}

interface MatchedRoute {
  id: string;
  pathname: string;
  params: Params<string>;
  data?: unknown;
  handle?: {
    breadcrumb?: {
      label: string;
      disabled?: boolean;
      isEditable?: boolean;
    };
  };
}

export const RQBreadcrumb: React.FC<Props> = ({
  onBlur,
  loading = false,
  disabled = false,
  recordName,
  placeholder,
  onRecordNameUpdate = () => {},
  autoFocus = false,
  defaultBreadcrumbs = [],
}) => {
  const [name, setName] = useState(recordName || "");
  const [isEditRecord, setIsEditRecord] = useState(false);
  const matchedRoutes = useMatches() as MatchedRoute[];
  const { validatePermission } = useRBAC();
  const { isValidPermission } = validatePermission("breadcrumbs", "update");

  useEffect(() => {
    setName(recordName);
  }, [recordName]);

  const autoFocusRef = useRef(false);
  useEffect(() => {
    if (autoFocusRef.current) {
      return;
    }

    if (autoFocus) {
      autoFocusRef.current = true;
      setIsEditRecord(true);
    }
  }, [autoFocus]);

  const breadcrumbs: ({
    pathname: string;
  } & MatchedRoute["handle"]["breadcrumb"])[] =
    defaultBreadcrumbs.length > 0
      ? defaultBreadcrumbs
      : matchedRoutes.reduce((result, route) => {
          return route.handle?.breadcrumb
            ? [...result, { ...route.handle.breadcrumb, pathname: route.pathname }]
            : result;
        }, []);

  const handleOnChange: React.ChangeEventHandler<HTMLInputElement> = (e) => {
    const updatedValue = e.target.value;

    if (!updatedValue) {
      // TODO: show toast
    }

    setName(updatedValue);
    onRecordNameUpdate?.(updatedValue);
  };

  const handleOnBlur = () => {
    setIsEditRecord(false);

    if (!name?.trim()) {
      setName(recordName);
      return;
    }

    onBlur?.(name);
  };

  const handleRecordNameEditClick = () => {
    if (disabled || !isValidPermission) {
      return;
    }

    setIsEditRecord(true);
  };

  // WCAG 1.3.1: every child of the <ol> is an <li>; separators are decorative.
  return breadcrumbs.length > 0 ? (
    <nav aria-label="Breadcrumb">
      <ol className="rq-breadcrumb">
        {loading ? (
          <li className="rq-breadcrumb-list-item">
            <Skeleton.Input active size="small" block />
          </li>
        ) : (
          breadcrumbs.map(({ label, isEditable, pathname, disabled: isPathDisabled }, index) => {
            const isLast = index === breadcrumbs.length - 1;
            return (
              <li key={index} className="rq-breadcrumb-list-item" aria-current={isLast ? "page" : undefined}>
                {isEditable ? (
                  isEditRecord ? (
                    <Input
                      autoFocus
                      value={name}
                      onChange={handleOnChange}
                      placeholder={placeholder}
                      className={`rq-breadcrumb-input`}
                      onBlur={() => {
                        handleOnBlur();
                      }}
                      onPressEnter={() => {
                        handleOnBlur();
                      }}
                    />
                  ) : (
                    <div className="rq-breadcrumb-record-name" title={name || placeholder}>
                      <Typography.Text className="record-name" ellipsis={true} onClick={handleRecordNameEditClick}>
                        {name || placeholder}
                      </Typography.Text>
                      {disabled || !isValidPermission ? null : (
                        <MdOutlineEdit className="edit-icon" onClick={handleRecordNameEditClick} />
                      )}
                    </div>
                  )
                ) : isPathDisabled || !isValidPermission ? (
                  <span className="rq-breadcrumb-item">{label}</span>
                ) : (
                  <Link to={pathname} className="rq-breadcrumb-item">
                    {label}
                  </Link>
                )}

                {isLast ? null : (
                  <span className="rq-breadcrumb-separator" aria-hidden="true">
                    <MdOutlineChevronRight />
                  </span>
                )}
              </li>
            );
          })
        )}
      </ol>
    </nav>
  ) : null;
};
