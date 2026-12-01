#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
import { parseArgs } from 'node:util';
import { exportPublicDemo } from './demo.mjs';

const { values } = parseArgs({ options: { out: { type: 'string' } }, strict: true });
if (!values.out) throw new Error('必须指定尚不存在的输出目录：--out <path>');
await exportPublicDemo(values.out);
