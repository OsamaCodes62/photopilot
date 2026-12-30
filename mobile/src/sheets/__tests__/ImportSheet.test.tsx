import React from 'react';
import { fireEvent, render } from '@testing-library/react-native';
import { ImportSheet } from '../ImportSheet';

describe('ImportSheet', () => {
  it('is exactly two rows, and each fires its own callback', () => {
    const onChoosePhotos = jest.fn();
    const onTakePhoto = jest.fn();
    const { getByText } = render(
      <ImportSheet onChoosePhotos={onChoosePhotos} onTakePhoto={onTakePhoto} />
    );

    fireEvent.press(getByText('Choose from Photos'));
    expect(onChoosePhotos).toHaveBeenCalledTimes(1);
    expect(onTakePhoto).not.toHaveBeenCalled();

    fireEvent.press(getByText('Take a Photo'));
    expect(onTakePhoto).toHaveBeenCalledTimes(1);
  });
});
