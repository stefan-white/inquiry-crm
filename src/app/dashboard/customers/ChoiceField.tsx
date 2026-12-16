import { Form, Select } from "antd";

type ChoiceFieldProps = {
  name: string;
  label: string;
  choices: readonly string[];
};

export function ChoiceField({ name, label, choices }: ChoiceFieldProps) {
  return (
    <Form.Item name={name} label={label}>
      <Select
        placeholder={`请选择${label}`}
        allowClear
        options={choices.map(value => ({ label: value, value }))}
      />
    </Form.Item>
  );
}
