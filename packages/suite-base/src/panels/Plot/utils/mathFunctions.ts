// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/
//
// This file incorporates work covered by the following copyright and
// permission notice:
//
//   Copyright 2018-2021 Cruise LLC
//
//   This source code is licensed under the Apache License, Version 2.0,
//   found at http://www.apache.org/licenses/LICENSE-2.0
//   You may not use this file except in compliance with the License.

import { MessagePath } from "@lichtblick/message-path";
import { MATH_FUNCTIONS } from "@lichtblick/suite-base/panels/Plot/constants";

export type MathFunction = (arg: number) => number;

interface PlotMathFunctions {
  [key: string]: (value: number) => number;
  negative: (value: number) => number;
  deg2rad: (value: number) => number;
  rad2deg: (value: number) => number;
}

export const mathFunctions: PlotMathFunctions = {
  ...MATH_FUNCTIONS,
  negative: (value: number) => -value,
  deg2rad: (degrees: number) => degrees * (Math.PI / 180),
  rad2deg: (radians: number) => radians * (180 / Math.PI),
};

// A Map, so that names such as `toString` do not resolve to Object.prototype members.
const UNARY_FUNCTIONS = new Map<string, MathFunction>(Object.entries(mathFunctions));

// Modifiers that take a number argument, as in `.@mul(3.6)`.
const ARGUMENT_FUNCTIONS = new Map<string, (argument: number) => MathFunction>([
  ["add", (argument) => (value) => value + argument],
  ["sub", (argument) => (value) => value - argument],
  ["mul", (argument) => (value) => value * argument],
  ["div", (argument) => (value) => value / argument],
]);

/**
 * Returns the function that a path's modifier applies to each plotted value. Returns undefined
 * when the path has no modifier, when the modifier is not a math function (such as
 * `derivative`), or when the argument does not match the modifier.
 */
export function mathFunctionFor(
  path: Pick<MessagePath, "modifier" | "modifierArgument">,
): MathFunction | undefined {
  const { modifier, modifierArgument } = path;
  if (modifier == undefined) {
    return undefined;
  }
  if (modifierArgument == undefined) {
    return UNARY_FUNCTIONS.get(modifier);
  }
  return ARGUMENT_FUNCTIONS.get(modifier)?.(modifierArgument);
}
