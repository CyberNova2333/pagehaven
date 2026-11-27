// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
export const ID_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
export const isRouteId = (value) => typeof value === 'string' && ID_RE.test(value);
