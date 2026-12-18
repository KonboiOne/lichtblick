// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { parseMessagePath } from "@lichtblick/message-path";
import {
  mathFunctionFor,
  mathFunctions,
} from "@lichtblick/suite-base/panels/Plot/utils/mathFunctions";
import { BasicBuilder } from "@lichtblick/test-builders";

describe("mathFunctions", () => {
  it("should correctly calculate the negative of a number", () => {
    const positiveNumber = BasicBuilder.number();
    const negativeNumber = positiveNumber * -1;

    expect(mathFunctions.negative(positiveNumber)).toBe(negativeNumber);
    expect(mathFunctions.negative(negativeNumber)).toBe(positiveNumber);
    expect(mathFunctions.negative(0)).toBe(-0);
  });

  it("should correctly convert degrees to radians", () => {
    expect(mathFunctions.deg2rad(0)).toBe(0);
    expect(mathFunctions.deg2rad(90)).toBeCloseTo(Math.PI / 2, 5);
    expect(mathFunctions.deg2rad(180)).toBeCloseTo(Math.PI, 5);
    expect(mathFunctions.deg2rad(360)).toBeCloseTo(2 * Math.PI, 5);
  });

  it("should correctly convert radians to degrees", () => {
    expect(mathFunctions.rad2deg(0)).toBe(0);
    expect(mathFunctions.rad2deg(Math.PI / 2)).toBeCloseTo(90, 5);
    expect(mathFunctions.rad2deg(Math.PI)).toBeCloseTo(180, 5);
    expect(mathFunctions.rad2deg(2 * Math.PI)).toBeCloseTo(360, 5);
  });
});

describe("mathFunctionFor", () => {
  function apply(path: string, value: number): number | undefined {
    return mathFunctionFor(parseMessagePath(path)!)?.(value);
  }

  it("applies modifiers that take a number argument", () => {
    expect(apply("/foo.val.@mul(3.6)", 10)).toBe(36);
    expect(apply("/foo.val.@div(4)", 10)).toBe(2.5);
    expect(apply("/foo.val.@add(-90)", 10)).toBe(-80);
    expect(apply("/foo.val.@sub(0.5)", 10)).toBe(9.5);
  });

  it("applies modifiers without an argument from both tables", () => {
    expect(apply("/foo.val.@abs", -2)).toBe(2);
    expect(apply("/foo.val.@negative", 2)).toBe(-2);
    expect(apply("/foo.val.@rad2deg", Math.PI)).toBeCloseTo(180, 5);
  });

  it("returns undefined when there is no math function to apply", () => {
    expect(mathFunctionFor(parseMessagePath("/foo.val")!)).toBeUndefined();
    expect(mathFunctionFor(parseMessagePath("/foo.val.@derivative")!)).toBeUndefined();
    expect(mathFunctionFor(parseMessagePath("/foo.val.@unknown")!)).toBeUndefined();
    expect(mathFunctionFor(parseMessagePath("/foo.val.@toString")!)).toBeUndefined();
    // An argument on a modifier that takes none, or none on one that needs it.
    expect(mathFunctionFor(parseMessagePath("/foo.val.@abs(2)")!)).toBeUndefined();
    expect(mathFunctionFor(parseMessagePath("/foo.val.@mul")!)).toBeUndefined();
  });
});
