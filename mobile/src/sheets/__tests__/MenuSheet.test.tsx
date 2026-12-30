import React from 'react';
import { fireEvent, render } from '@testing-library/react-native';
import { Alert } from 'react-native';
import { MenuSheet } from '../MenuSheet';
import { saveActionLabel } from '../../persistence/photoLibrary';

describe('MenuSheet', () => {
  it('shows the edit count as Edit history\'s detail', () => {
    const { getByText } = render(
      <MenuSheet
        editCount={3}
        onEditHistory={jest.fn()}
        onBasicAdjustments={jest.fn()}
        onStartOver={jest.fn()}
      />
    );
    expect(getByText('3 steps')).toBeTruthy();
  });

  it('Edit history and Basic adjustments fire immediately, with no confirmation', () => {
    const onEditHistory = jest.fn();
    const onBasicAdjustments = jest.fn();
    const { getByText } = render(
      <MenuSheet
        editCount={0}
        onEditHistory={onEditHistory}
        onBasicAdjustments={onBasicAdjustments}
        onStartOver={jest.fn()}
      />
    );
    fireEvent.press(getByText('Edit history'));
    fireEvent.press(getByText('Basic adjustments'));
    expect(onEditHistory).toHaveBeenCalledTimes(1);
    expect(onBasicAdjustments).toHaveBeenCalledTimes(1);
  });

  it('there is no "Compare with original" row — comparing is automatic on the stage now', () => {
    const { queryByText } = render(
      <MenuSheet
        editCount={1}
        onEditHistory={jest.fn()}
        onBasicAdjustments={jest.fn()}
        onStartOver={jest.fn()}
      />
    );
    expect(queryByText('Compare with original')).toBeNull();
  });

  it('shows an in-app report action only when the result host supplies it', () => {
    const onReportGeneratedContent = jest.fn();
    const { getByText } = render(
      <MenuSheet
        editCount={1}
        onEditHistory={jest.fn()}
        onBasicAdjustments={jest.fn()}
        onReportGeneratedContent={onReportGeneratedContent}
        onStartOver={jest.fn()}
      />
    );

    fireEvent.press(getByText('Report this result'));
    expect(onReportGeneratedContent).toHaveBeenCalledTimes(1);
  });

  it('Start over asks first — pressing the row does not call onStartOver directly', () => {
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    const onStartOver = jest.fn();
    const { getByText } = render(
      <MenuSheet
        editCount={2}
        onEditHistory={jest.fn()}
        onBasicAdjustments={jest.fn()}
        onStartOver={onStartOver}
      />
    );

    fireEvent.press(getByText('Start over'));

    expect(alertSpy).toHaveBeenCalledTimes(1);
    expect(onStartOver).not.toHaveBeenCalled();
    alertSpy.mockRestore();
  });

  it('confirming the alert\'s destructive action is what actually calls onStartOver', () => {
    const onStartOver = jest.fn();
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation((_title, _msg, buttons) => {
      const destructive = buttons?.find((b) => b.style === 'destructive');
      destructive?.onPress?.();
    });
    const { getByText } = render(
      <MenuSheet
        editCount={2}
        onEditHistory={jest.fn()}
        onBasicAdjustments={jest.fn()}
        onStartOver={onStartOver}
      />
    );

    fireEvent.press(getByText('Start over'));

    expect(onStartOver).toHaveBeenCalledTimes(1);
    alertSpy.mockRestore();
  });

  describe('the Save row', () => {
    it('is absent unless the host screen asks for it — Result has its own Save button', () => {
      const { queryByText } = render(
        <MenuSheet
          editCount={1}
          onEditHistory={jest.fn()}
          onBasicAdjustments={jest.fn()}
          onStartOver={jest.fn()}
        />
      );
      expect(queryByText(saveActionLabel)).toBeNull();
    });

    it('fires immediately when present — saving is never behind a confirmation', () => {
      const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
      const onSave = jest.fn();
      const { getByText } = render(
        <MenuSheet
          editCount={0}
          onSave={onSave}
          onEditHistory={jest.fn()}
          onBasicAdjustments={jest.fn()}
          onStartOver={jest.fn()}
        />
      );

      fireEvent.press(getByText(saveActionLabel));

      expect(onSave).toHaveBeenCalledTimes(1);
      expect(alertSpy).not.toHaveBeenCalled();
      alertSpy.mockRestore();
    });

    it('is available with no edits at all — plan/07 §2.7: Save is never gated', () => {
      const onSave = jest.fn();
      const { getByText } = render(
        <MenuSheet
          editCount={0}
          onSave={onSave}
          onEditHistory={jest.fn()}
          onBasicAdjustments={jest.fn()}
          onStartOver={jest.fn()}
        />
      );
      fireEvent.press(getByText(saveActionLabel));
      expect(onSave).toHaveBeenCalledTimes(1);
    });

    it('says so and stops accepting presses while a save is in flight', () => {
      const onSave = jest.fn();
      const { getByText, queryByText } = render(
        <MenuSheet
          editCount={1}
          onSave={onSave}
          saving
          onEditHistory={jest.fn()}
          onBasicAdjustments={jest.fn()}
          onStartOver={jest.fn()}
        />
      );

      expect(queryByText(saveActionLabel)).toBeNull();
      fireEvent.press(getByText('Saving\u2026'));
      expect(onSave).not.toHaveBeenCalled();
    });
  });
});
